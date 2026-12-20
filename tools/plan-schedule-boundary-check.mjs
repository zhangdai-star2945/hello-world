#!/usr/bin/env node
/**
 * F15 · 网页端 AI 导入定期购边界自检（task-74）
 * 全部真实走 planApi.savePlan + 账号计划时钟 + planApi.runCheck（真实下单/待确认/日志），不写假模型：
 *   A 每 N 天：首日前 1 天 / 首日 00:00 / 首日 08:59:59.999 不触发；首日 09:00 起首次触发一次；间隔与下一次正确；同刻重跑不重复；
 *   B 持续次数 3 → 恰好 3 笔后 done、nextRunAt=null、cycleCount=3，第 4 周期（即使到点/补跑）不再下单；
 *   C 结束日 23:59 后不再生成（下一次越界即 done；结束日当天 09:00 仍可执行）；
 *   D 每周几 / 每月几日自首次日 09:00 起算并受持续次数约束；
 *   E 校验（非法首次日/过去首次日/次数越界/结束日早于首日/缺次数或结束日）；
 *   F 编辑首次日会重算 nextRunAt；旧计划（无首次日/无持续限制）保持原语义（interval 保存即到期）；
 *   G 待确认档：达到次数后 done 不再生成 pending，已生成 pending 仍可确认下单；
 *   H 一次补跑跨多个周期仍按次数上限截断（不超买）。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
function createFakeStorage() { const map = new Map(); return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), clear: () => map.clear(), key: (i) => Array.from(map.keys())[i] ?? null, get length() { return map.size; } }; }
globalThis.localStorage = createFakeStorage();
globalThis.sessionStorage = createFakeStorage();

const mockMod = await import('../src/js/api/mock-api.js');
const api = mockMod.default; mockMod.setNetworkDelay(0, 1);
const planApi = (await import('../src/js/api/plan-api.js')).default;

const USER = 'u-13800138000';
const CLOCK_KEY = 'sxg:clock:' + USER;
const ORDERS_KEY = 'sxg:orders:' + USER;
const PLANS_KEY = 'sxg:plans:' + USER;
let passed = 0; const failures = [];
const check = (name, cond, detail = '') => { if (cond) { passed += 1; return; } failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); };
const eq = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
const at = (y, m, d, hh = 9, mm = 0, ss = 0, ms = 0) => new Date(y, m - 1, d, hh, mm, ss, ms).getTime();
const DAY = 86400000;
const FIRST = at(2027, 1, 5, 9, 0, 0, 0); // 2027-01-05 周二 09:00 本地时间
const orders = () => { try { const a = JSON.parse(localStorage.getItem(ORDERS_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
function setClock(ts) { localStorage.setItem(CLOCK_KEY, JSON.stringify({ baseTs: ts, day: 0, updatedAt: ts })); }
async function freshEnv() { localStorage.clear(); sessionStorage.clear(); mockMod.setNetworkDelay(0, 1); const seed = api.bootstrap(); const r = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true }); localStorage.setItem(ORDERS_KEY, '[]'); localStorage.removeItem(PLANS_KEY); localStorage.removeItem('sxg:plan-pending:' + USER); localStorage.removeItem('sxg:plan-logs:' + USER); return { seed, r }; }
const rawOf = async (id) => (await planApi.getPlan(id)).data.raw;
const intervalDraft = (over = {}) => ({
  name: 'F15 边界 · 每2天', productId: 'p-1004', specId: 's-5kg', qty: 1,
  schedule: { kind: 'interval', everyDays: 2, weekday: 1, monthDay: 1, hour: 9, leadDays: 0, offsetDays: 0 },
  conditions: { mode: 'all', items: [] }, action: 'auto',
  guards: { budgetCents: 5000000, autoMaxCents: 5000000 }, budgetCents: 5000000,
  firstDate: '2027-01-05', durationMode: 'count', repeatCount: 3, endDate: null,
  ...over,
});

console.log('\n[0] 环境：真实计划 API + 固定账号时钟');
let env = await freshEnv();
check('种子化 + 买家登录', env.seed.seeded === true && env.r.ok === true);
setClock(at(2027, 1, 4, 9, 0, 0, 0));
let clk = await planApi.getClock();
check('测试时钟可精确设置到任意毫秒（2027-01-04 09:00:00.000）', clk.ok === true && clk.data.nowTs === at(2027, 1, 4, 9, 0, 0, 0));

console.log('\n[A] 每 2 天 + 首次采购日 2027-01-05 + 共 3 次（自动下单）：首日前不触发 → 首日 09:00 触发 → 间隔正确 → 恰 3 笔后 done');
let saved = await planApi.savePlan(intervalDraft());
check('savePlan 成功并落库 firstDate/repeatCount/durationMode/budgetCents；nextRunAt=首次采购日 09:00（不是保存时刻）', saved.ok === true && saved.data.plan.firstDate === '2027-01-05' && saved.data.plan.repeatCount === 3 && saved.data.plan.durationMode === 'count' && saved.data.plan.nextRunAt === FIRST && saved.data.plan.status === 'active', JSON.stringify(saved.error || saved.data && { next: saved.data.plan.nextRunAt, want: FIRST }));
const planA = saved.data.plan.id;
check('保存后未执行：订单 0 笔（保存本身不立即下单）', orders().length === 0);
let rc = await planApi.runCheck({});
check('首日前 1 天（01-04 09:00）runCheck：0 笔订单、未生成 pending、计划仍 active，nextRunAt 仍为首日 09:00', rc.ok === true && rc.data.executed.length === 0 && rc.data.pendings.length === 0 && orders().length === 0 && (await rawOf(planA)).status === 'active' && (await rawOf(planA)).nextRunAt === FIRST);
setClock(at(2027, 1, 4, 23, 59, 59, 999)); rc = await planApi.runCheck({});
check('首日前 1 天 23:59:59.999：仍不触发（0 笔）', rc.data.executed.length === 0 && orders().length === 0 && (await rawOf(planA)).nextRunAt === FIRST);
setClock(at(2027, 1, 5, 0, 0, 0, 0)); rc = await planApi.runCheck({});
check('首日 00:00:00.000：不触发（0 笔），nextRunAt 仍为 09:00，状态 active', rc.data.executed.length === 0 && orders().length === 0 && (await rawOf(planA)).nextRunAt === FIRST && (await rawOf(planA)).status === 'active');
setClock(at(2027, 1, 5, 8, 59, 59, 999)); rc = await planApi.runCheck({});
check('首日 09:00 前 1ms（08:59:59.999）：不触发（0 笔）', rc.data.executed.length === 0 && orders().length === 0);
setClock(FIRST); rc = await planApi.runCheck({});
let rawA = await rawOf(planA);
check('首日 09:00:00.000：首次触发一次 → 订单 1 笔（source.type=plan、source.planId 正确、createdAt=首日 09:00）', rc.ok === true && rc.data.executed.length === 1 && orders().length === 1 && orders()[0].source && orders()[0].source.type === 'plan' && orders()[0].source.planId === planA && orders()[0].createdAt === FIRST, JSON.stringify(rc.data && rc.data.executed.map((e) => e.decision && e.decision.nextRunAt)));
check('首次执行后：nextRunAt = 首次日 09:00 + 2 天（01-07 09:00）、cycleCount=1、runCount=1、lastRunAt=首日 09:00、仍 active', rawA.nextRunAt === FIRST + 2 * DAY && rawA.cycleCount === 1 && rawA.runCount === 1 && rawA.lastRunAt === FIRST && rawA.status === 'active', JSON.stringify({ next: rawA.nextRunAt, cc: rawA.cycleCount, rc: rawA.runCount, status: rawA.status }));
check('日志含 auto-ordered（at=首日 09:00）；尚无 recurrence-done', rc.data.logs.some((l) => l.outcome === 'auto-ordered' && l.at === FIRST) && !rc.data.logs.some((l) => l.outcome === 'recurrence-done'));
rc = await planApi.runCheck({});
check('同一时刻（首日 09:00）重复 runCheck：不重复下单（仍 1 笔），不重复生成 pending', rc.data.executed.length === 0 && orders().length === 1 && rc.data.pendings.length === 0);
setClock(at(2027, 1, 6, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('间隔中（01-06 09:00，首日后仅 1 天）：不触发（仍 1 笔），nextRunAt 仍 01-07 09:00', rc.data.executed.length === 0 && orders().length === 1 && (await rawOf(planA)).nextRunAt === FIRST + 2 * DAY);
setClock(FIRST + 2 * DAY - 1); rc = await planApi.runCheck({});
check('第 2 个周期前 1ms（01-07 08:59:59.999）：不触发（仍 1 笔）', rc.data.executed.length === 0 && orders().length === 1);
setClock(FIRST + 2 * DAY); rc = await planApi.runCheck({});
rawA = await rawOf(planA);
check('第 2 个周期 01-07 09:00：再触发 1 次 → 订单 2 笔（最新一笔 createdAt=01-07 09:00）；nextRunAt=01-09 09:00、cycleCount=2、仍 active', rc.data.executed.length === 1 && orders().length === 2 && orders()[0].createdAt === FIRST + 2 * DAY && rawA.nextRunAt === FIRST + 4 * DAY && rawA.cycleCount === 2 && rawA.status === 'active', JSON.stringify({ n: orders().length, next: rawA.nextRunAt, cc: rawA.cycleCount, createdAt: orders().map((o) => o.createdAt) }));
setClock(FIRST + 4 * DAY - 1); rc = await planApi.runCheck({});
check('第 3 个周期前 1ms（01-09 08:59:59.999）：仍 2 笔', rc.data.executed.length === 0 && orders().length === 2);
setClock(FIRST + 4 * DAY); rc = await planApi.runCheck({});
rawA = await rawOf(planA);
check('第 3 个周期 01-09 09:00：第 3 次触发 → 订单恰 3 笔（createdAt 集合依次 01-05/01-07/01-09 09:00）', rc.data.executed.length === 1 && orders().length === 3 && JSON.stringify(orders().map((o) => o.createdAt).slice().sort((a, b) => a - b)) === JSON.stringify([FIRST, FIRST + 2 * DAY, FIRST + 4 * DAY]), JSON.stringify(orders().map((o) => o.createdAt)));
check('达到持续次数 3：计划自动 done、nextRunAt=null、cycleCount=3、runCount=3、lastRunAt=01-09 09:00；日志 recurrence-done 含「共 3 次」「不再生成下一笔」', rawA.status === 'done' && rawA.nextRunAt === null && rawA.cycleCount === 3 && rawA.runCount === 3 && rawA.lastRunAt === FIRST + 4 * DAY && rc.data.logs.some((l) => l.outcome === 'recurrence-done' && l.message.includes('共 3 次') && l.message.includes('不再生成下一笔')), JSON.stringify({ status: rawA.status, next: rawA.nextRunAt, cc: rawA.cycleCount, runCount: rawA.runCount }));
rc = await planApi.runCheck({});
check('done 后同一时刻重跑：不执行、不加订单/日志', rc.data.executed.length === 0 && orders().length === 3 && !rc.data.logs.some((l) => l.outcome === 'auto-ordered'));
setClock(FIRST + 6 * DAY); rc = await planApi.runCheck({});
check('第 4 个周期（01-11 09:00，本应下一次）：不生成第 4 笔（仍 3 笔），计划保持 done', rc.data.executed.length === 0 && orders().length === 3 && (await rawOf(planA)).status === 'done');
setClock(FIRST + 20 * DAY); rc = await planApi.runCheck({});
check('更久之后（01-25 09:00）：仍不生成（3 笔），不会复活', rc.data.executed.length === 0 && orders().length === 3 && (await rawOf(planA)).status === 'done');
let ov = await planApi.getOverview();
check('概览：doneCount=1、activeCount=0；计划 done、nextRunAt=null；订单 3 笔均为 plan 来源', ov.ok === true && ov.data.stats.doneCount === 1 && ov.data.stats.activeCount === 0 && ov.data.plans[0].status === 'done' && ov.data.plans[0].nextRunAt === null && orders().every((o) => o.source && o.source.type === 'plan' && o.source.planId === planA));

console.log('\n[B] 结束日边界：每 2 天 + 首日 01-05 + 结束日 01-08 → 01-05、01-07 两笔后即 done（下一次 01-09 越界）；之后 01-08 23:59 / 01-09 09:00 不再触发');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
saved = await planApi.savePlan(intervalDraft({ name: 'F15 边界 · 结束日', durationMode: 'endDate', repeatCount: null, endDate: '2027-01-08' }));
check('结束日模式保存：endDate=2027-01-08、repeatCount=null、nextRunAt=首日 09:00', saved.ok === true && saved.data.plan.endDate === '2027-01-08' && saved.data.plan.durationMode === 'endDate' && saved.data.plan.repeatCount === null && saved.data.plan.nextRunAt === FIRST, JSON.stringify(saved.error));
const planB = saved.data.plan.id;
setClock(FIRST); rc = await planApi.runCheck({});
let rawB = await rawOf(planB);
check('01-05 09:00：订单 1 笔；nextRunAt=01-07 09:00（≤ 01-08 23:59:59.999）；仍 active', rc.data.executed.length === 1 && orders().length === 1 && rawB.nextRunAt === FIRST + 2 * DAY && rawB.status === 'active' && rawB.cycleCount === 1);
setClock(FIRST + 2 * DAY); rc = await planApi.runCheck({});
rawB = await rawOf(planB);
check('01-07 09:00：订单 2 笔；下一次原始推算 01-09 09:00 已晚于结束日 01-08 23:59:59.999 → 自动 done、nextRunAt=null；日志含结束日自动完成', rc.data.executed.length === 1 && orders().length === 2 && rawB.nextRunAt === null && rawB.status === 'done' && rawB.cycleCount === 2 && rc.data.logs.some((l) => l.outcome === 'recurrence-done' && l.message.includes('已到结束日') && l.message.includes('2027-01-08') && l.message.includes('不再生成下一笔')), JSON.stringify({ next: rawB.nextRunAt, status: rawB.status, cc: rawB.cycleCount }));
setClock(at(2027, 1, 8, 23, 59, 59, 999)); rc = await planApi.runCheck({});
check('结束日当天 23:59:59.999：不再触发（done，仍 2 笔）', rc.data.executed.length === 0 && orders().length === 2);
setClock(at(2027, 1, 9, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('结束日次日 01-09 09:00（原下一周期）：不触发（仍 2 笔），done 保持', rc.data.executed.length === 0 && orders().length === 2 && (await rawOf(planB)).status === 'done');
setClock(at(2027, 1, 15, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('一周后 01-15 09:00：仍不再生成（2 笔）', rc.data.executed.length === 0 && orders().length === 2);

console.log('\n[C] 结束日当天包含：每 1 天 + 首日=结束日 01-05 → 01-05 09:00 一笔后 done；01-06 00:00 之后不再生成');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
saved = await planApi.savePlan(intervalDraft({ name: 'F15 边界 · 当日结束', everyDays: 1, schedule: { kind: 'interval', everyDays: 1, weekday: 1, monthDay: 1, hour: 9, leadDays: 0, offsetDays: 0 }, durationMode: 'endDate', repeatCount: null, endDate: '2027-01-05' }));
const planC = saved.ok ? saved.data.plan.id : '';
setClock(FIRST); rc = await planApi.runCheck({});
let rawC = await rawOf(planC);
check('结束日 01-05 当天 09:00 仍可执行：订单 1 笔；下一周期 01-06 09:00 > 01-05 23:59:59.999 → done、nextRunAt=null', saved.ok === true && rc.data.executed.length === 1 && orders().length === 1 && rawC.status === 'done' && rawC.nextRunAt === null);
setClock(at(2027, 1, 6, 0, 0, 0, 0)); rc = await planApi.runCheck({});
check('结束日 23:59 之后的次日 00:00：不再生成（仍 1 笔）', rc.data.executed.length === 0 && orders().length === 1);
setClock(at(2027, 1, 6, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('次日 09:00：不再生成（仍 1 笔）', rc.data.executed.length === 0 && orders().length === 1);

console.log('\n[D] 每周几：首日 2027-01-06（周三）09:00 → 每周三 09:00，共 2 次后 done；非周三/第 3 个周三不再触发');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
const WED1 = at(2027, 1, 6, 9, 0, 0, 0); const WED2 = at(2027, 1, 13, 9, 0, 0, 0); const WED3 = at(2027, 1, 20, 9, 0, 0, 0);
saved = await planApi.savePlan(intervalDraft({ name: 'F15 边界 · 每周三', firstDate: '2027-01-06', repeatCount: 2, schedule: { kind: 'weekly', weekday: 3, everyDays: 7, monthDay: 1, hour: 9, leadDays: 0, offsetDays: 0 } }));
check('每周三 + 首次日 2027-01-06 + 共 2 次：保存成功，nextRunAt=首日 09:00（不早于首日）', saved.ok === true && saved.data.plan.nextRunAt === WED1, JSON.stringify(saved.error));
const planD = saved.ok ? saved.data.plan.id : '';
setClock(at(2027, 1, 5, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('首日前一天（01-05 周二 09:00）：不触发（0 笔）', rc.data.executed.length === 0 && orders().length === 0);
setClock(WED1); rc = await planApi.runCheck({});
let rawD = await rawOf(planD);
check('首个周三 01-06 09:00：订单 1 笔；nextRunAt=下一个周三 01-13 09:00、cycleCount=1、active', rc.data.executed.length === 1 && orders().length === 1 && rawD.nextRunAt === WED2 && rawD.cycleCount === 1 && rawD.status === 'active', JSON.stringify({ n: orders().length, next: rawD.nextRunAt, want: WED2 }));
setClock(at(2027, 1, 8, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('非周三（01-08 周五 09:00）：不触发（仍 1 笔）', rc.data.executed.length === 0 && orders().length === 1);
setClock(WED2); rc = await planApi.runCheck({});
rawD = await rawOf(planD);
check('第二个周三 01-13 09:00：订单 2 笔后达到共 2 次 → done、nextRunAt=null、cycleCount=2', rc.data.executed.length === 1 && orders().length === 2 && orders()[0].createdAt === WED2 && rawD.nextRunAt === null && rawD.status === 'done' && rawD.cycleCount === 2, JSON.stringify(orders().map((o) => o.createdAt)));
setClock(WED3); rc = await planApi.runCheck({});
check('第三个周三 01-20 09:00：不生成第 3 笔（仍 2 笔，done）', rc.data.executed.length === 0 && orders().length === 2 && (await rawOf(planD)).status === 'done');

console.log('\n[D2] 每月几日：首日 2027-01-05 09:00、每月 5 日、共 2 次 → 01-05、02-05 两笔后 done；03-05 不再触发');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
const M1 = at(2027, 1, 5, 9, 0, 0, 0); const M2 = at(2027, 2, 5, 9, 0, 0, 0); const M3 = at(2027, 3, 5, 9, 0, 0, 0);
saved = await planApi.savePlan(intervalDraft({ name: 'F15 边界 · 每月5日', firstDate: '2027-01-05', repeatCount: 2, schedule: { kind: 'monthly', monthDay: 5, everyDays: 7, weekday: 1, hour: 9, leadDays: 0, offsetDays: 0 } }));
check('每月 5 日 + 首次日 2027-01-05 + 共 2 次：nextRunAt=2027-01-05 09:00', saved.ok === true && saved.data.plan.nextRunAt === M1);
const planE = saved.ok ? saved.data.plan.id : '';
setClock(M1); rc = await planApi.runCheck({});
let rawE = await rawOf(planE);
check('01-05 09:00：订单 1 笔；nextRunAt=2027-02-05 09:00、active', rc.data.executed.length === 1 && orders().length === 1 && rawE.nextRunAt === M2 && rawE.status === 'active', JSON.stringify({ next: rawE.nextRunAt, want: M2 }));
setClock(at(2027, 1, 20, 9, 0, 0, 0)); rc = await planApi.runCheck({});
check('月中 01-20 09:00：不触发（仍 1 笔）', rc.data.executed.length === 0 && orders().length === 1);
setClock(M2); rc = await planApi.runCheck({});
rawE = await rawOf(planE);
check('02-05 09:00：订单 2 笔后 done、nextRunAt=null、cycleCount=2', rc.data.executed.length === 1 && orders().length === 2 && rawE.nextRunAt === null && rawE.status === 'done' && rawE.cycleCount === 2);
setClock(M3); rc = await planApi.runCheck({});
check('03-05 09:00：不生成第 3 笔（仍 2 笔、done）', rc.data.executed.length === 0 && orders().length === 2 && (await rawOf(planE)).status === 'done');

console.log('\n[E] 校验：非法/过去首次日、次数越界、结束日早于首日、缺字段均拒绝且不落库');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
const bads = [
  ['首次日格式非法 2027-02-30', { firstDate: '2027-02-30' }],
  ['首次日早于计划时钟今天 2027-01-03', { firstDate: '2027-01-03' }],
  ['repeatCount=0', { repeatCount: 0 }],
  ['repeatCount=366', { repeatCount: 366 }],
  ['repeatCount=1.5', { repeatCount: 1.5 }],
  ['durationMode=count 但缺 repeatCount', { durationMode: 'count', repeatCount: null }],
  ['durationMode=endDate 但缺 endDate', { durationMode: 'endDate', endDate: null }],
  ['结束日 2027-01-04 早于首次日 2027-01-05', { durationMode: 'endDate', repeatCount: null, endDate: '2027-01-04' }],
  ['durationMode 非法', { durationMode: 'sometimes' }],
];
for (const [label, over] of bads) {
  const r = await planApi.savePlan(intervalDraft(over));
  check('拒绝：' + label + ' → INVALID_PLAN', r.ok === false && r.error.code === 'INVALID_PLAN', JSON.stringify(r.error));
}
check('非法请求零写入：计划表仍为空、订单 0', JSON.parse(localStorage.getItem(PLANS_KEY) || '[]').length === 0 && orders().length === 0);

console.log('\n[F] 编辑首次日重算 nextRunAt；旧计划（无首次日/无持续次数/无结束日）保持旧语义（interval 保存即到期，不受 F15 影响）');
saved = await planApi.savePlan(intervalDraft({ name: 'F15 编辑首次日', repeatCount: 2 }));
const planF = saved.ok ? saved.data.plan.id : '';
let rawF = await rawOf(planF);
check('新建：nextRunAt=2027-01-05 09:00', rawF.nextRunAt === FIRST);
const edited = await planApi.savePlan({ ...rawF, firstDate: '2027-01-07' });
rawF = edited.ok ? await rawOf(planF) : rawF;
check('编辑首次日 01-05→01-07：nextRunAt 重算为 2027-01-07 09:00；重复次数 2 保留', edited.ok === true && rawF.nextRunAt === at(2027, 1, 7, 9, 0, 0, 0) && rawF.repeatCount === 2 && rawF.firstDate === '2027-01-07', JSON.stringify(edited.error || { next: rawF.nextRunAt }));
const editedCount = await planApi.savePlan({ ...rawF, repeatCount: 4 });
rawF = editedCount.ok ? await rawOf(planF) : rawF;
check('编辑持续次数 2→4 落库', editedCount.ok === true && rawF.repeatCount === 4 && rawF.nextRunAt === at(2027, 1, 7, 9, 0, 0, 0));
// 旧计划：无首次日 / 无持续限制
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
const legacyDraft = intervalDraft({ name: '旧计划 · 无首次日', firstDate: null, durationMode: 'forever', repeatCount: null, endDate: null });
delete legacyDraft.budgetCents;
saved = await planApi.savePlan(legacyDraft);
const planL = saved.ok ? saved.data.plan.id : '';
let rawL = await rawOf(planL);
check('旧计划（无首次日）：interval 保存即到期 nextRunAt=当前时钟；无 firstDate/repeatCount 限制', saved.ok === true && rawL.nextRunAt === at(2027, 1, 4, 9, 0, 0, 0) && (rawL.firstDate === null || rawL.firstDate === undefined) && rawL.repeatCount === null);
rc = await planApi.runCheck({});
rawL = await rawOf(planL);
check('旧计划立即可执行：1 笔订单，nextRunAt=当前+2 天，状态仍 active（不自动 done）', rc.data.executed.length === 1 && orders().length === 1 && rawL.nextRunAt === at(2027, 1, 4, 9, 0, 0, 0) + 2 * DAY && rawL.status === 'active');
setClock(at(2027, 1, 4, 9, 0, 0, 0) + 2 * DAY); rc = await planApi.runCheck({});
check('旧计划第二周期（+2 天）：再 1 笔，仍 active（长期持续）', rc.data.executed.length === 1 && orders().length === 2 && (await rawOf(planL)).status === 'active');

console.log('\n[G] 待确认档：每 2 天 + 首日 + 共 2 次 → 生成 2 张 pending 后 done；第 3 周期不再生成；已生成 pending 仍可确认下单');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
saved = await planApi.savePlan(intervalDraft({ name: 'F15 待确认 · 共2次', action: 'confirm', repeatCount: 2 }));
const planG = saved.ok ? saved.data.plan.id : '';
rc = await planApi.runCheck({});
check('首日前不生成 pending', saved.ok === true && rc.data.pendings.length === 0 && rc.data.executed.length === 0);
setClock(FIRST); rc = await planApi.runCheck({});
check('首日 09:00：生成 1 张待确认采购单（pending），未直接下单（订单 0）；计划 active、cycleCount=1、nextRunAt=01-07 09:00', rc.data.pendings.length === 1 && rc.data.executed.length === 0 && orders().length === 0 && (await rawOf(planG)).status === 'active' && (await rawOf(planG)).cycleCount === 1 && (await rawOf(planG)).nextRunAt === FIRST + 2 * DAY);
const pd1 = rc.data.pendings[0].id;
setClock(FIRST + 2 * DAY); rc = await planApi.runCheck({});
const rawG = await rawOf(planG);
check('01-07 09:00：生成第 2 张 pending 后达到共 2 次 → done、nextRunAt=null、cycleCount=2、runCount 仍 0（待确认尚未下单）；pending 总数 2、订单 0', rc.data.pendings.length === 1 && rawG.status === 'done' && rawG.nextRunAt === null && rawG.cycleCount === 2 && rawG.runCount === 0 && orders().length === 0 && (await planApi.getOverview()).data.pending.length === 2, JSON.stringify({ status: rawG.status, next: rawG.nextRunAt, cc: rawG.cycleCount, pend: rc.data.pendings.length }));
setClock(FIRST + 4 * DAY); rc = await planApi.runCheck({});
check('第 3 周期（01-09 09:00）：不再生成 pending（0），计划仍 done，订单仍 0', rc.data.pendings.length === 0 && rc.data.executed.length === 0 && orders().length === 0 && (await rawOf(planG)).status === 'done');
const confirmed = await planApi.confirmPending(pd1);
check('已生成的第 1 张 pending 仍可确认 → 订单 1 笔（来源 planId 正确）；计划保持 done（不复活生成新单）', confirmed.ok === true && orders().length === 1 && orders()[0].source && orders()[0].source.planId === planG && (await rawOf(planG)).status === 'done');

console.log('\n[H] 补跑防超买：时钟从首日前直接跳到第 4 个周期（01-11 09:00，应到 01-05/07/09/11 共 4 个周期）→ 按持续次数 3 截断，只生成 3 笔（01-05/07/09）后 done，不生成第 4 笔');
env = await freshEnv(); setClock(at(2027, 1, 4, 9, 0, 0, 0));
saved = await planApi.savePlan(intervalDraft({ name: 'F15 补跑不超买', repeatCount: 3 }));
const planH = saved.ok ? saved.data.plan.id : '';
setClock(FIRST + 6 * DAY); rc = await planApi.runCheck({});
let rawH = await rawOf(planH);
check('一次 runCheck 补跑：仅生成 3 笔订单（createdAt=01-05/07/09 09:00），第 4 个到期周期 01-11 被截断', rc.ok === true && orders().length === 3 && JSON.stringify(orders().map((o) => o.createdAt).slice().sort((a, b) => a - b)) === JSON.stringify([FIRST, FIRST + 2 * DAY, FIRST + 4 * DAY]), JSON.stringify({ n: orders().length, ats: orders().map((o) => o.createdAt) }));
check('补跑后计划 done、nextRunAt=null、cycleCount=3、runCount=3、lastRunAt=01-09 09:00（未被执行/裁掉的周期不污染 lastRunAt）', rawH.status === 'done' && rawH.nextRunAt === null && rawH.cycleCount === 3 && rawH.runCount === 3 && rawH.lastRunAt === FIRST + 4 * DAY, JSON.stringify({ status: rawH.status, next: rawH.nextRunAt, cc: rawH.cycleCount, rc: rawH.runCount, last: rawH.lastRunAt }));
rc = await planApi.runCheck({});
check('补跑后再 runCheck：不再新增（仍 3 笔）', rc.data.executed.length === 0 && orders().length === 3);

console.log('\n[I] 静态：网页 plan-api 含首次日/持续次数/结束日逻辑且不改 core；页面/解析器提示新口径');
const apiSrc = readSrc('src/js/api/plan-api.js');
const pageSrc = readSrc('src/js/features/plan-import-page.js');
const parseSrc = readSrc('src/js/utils/plan-text-parse.js');
check('plan-api 含 F15 实现：validateScheduleMeta / normalizeScheduleMeta / applyRecurrenceLimits / recurrence-done / firstDate 首日首执行', ['function validateScheduleMeta', 'function normalizeScheduleMeta', 'function applyRecurrenceLimits', "outcome: 'recurrence-done'", 'const firstTs = plan && plan.firstDate', 'scheduleDateToTs(plan.firstDate', 'cycleCount: bounded.cycleCount'].every((k) => apiSrc.includes(k)));
check('未改 core：core/plan.js / core/plan-engine.js 未新增 recurrence/firstDate 逻辑（仅 web plan-api 承载）', !readSrc('src/js/core/plan.js').includes('applyRecurrenceLimits') && !readSrc('src/js/core/plan-engine.js').includes('applyRecurrenceLimits') && !readSrc('src/js/core/plan.js').includes('firstDate'));
check('页面：首次日/持续次数/结束日随 draft 落库；提示「首日前不触发」「首次日当天 09:00 首次执行」「不再生成第 N+1 笔 / 下一笔」「结束日 23:59」', ['firstDate: firstDate || null', 'durationMode, repeatCount', 'endDate: endDateRaw || null', 'source: { imported: true, editable: true }', '首日前不触发', '首次日当天 09:00 首次执行', '不再生成下一笔', '结束日 23:59'].every((k) => pageSrc.includes(k)));
check('解析器提示更新：不再称「仅记录/仅作参考/立即到期起算」，改为首日 09:00 起算与自动完成 done', !parseSrc.includes('仅作记录参考') && !parseSrc.includes('仅记录在计划备注') && !parseSrc.includes('可手动暂停/结束）') && parseSrc.includes('自首次采购日 09:00 起算') && parseSrc.includes('计划自动完成（done）'));

console.log('');
if (failures.length) { console.log('FAIL plan-schedule-boundary：' + passed + ' passed, ' + failures.length + ' failed'); failures.forEach((item) => console.log('   - ' + item)); process.exit(1); }
console.log('OK plan-schedule-boundary：' + passed + ' assertions passed');
