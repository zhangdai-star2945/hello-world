# 定期购 · 定期采购与条件触发设计（CR-03）

> 本文是「定期购」分支相对「双休购物」的**增量设计**，也是页面实现的冻结契约。
> 基线：双休购物 v1.0.0 / SCHEMA_VERSION 3（`docs/08-cr02-*.md`）。
> 原则：**界面基本不变**，只做加法——品牌改名 + 新增「定期购」功能域，既有页面与既有存储键一律不动。

---

## 0. 一句话

在原有商城之上，加一层「**计划**」：

1. **定期采购任务**：按周 / 按月 / 每隔 N 天 / 指定日期，自动采购指定商品（含数量、规格）。
2. **判定条件**：商品参数达到阈值后才真正下单（到手价、库存/到货、评分、评价数、距上次采购天数、距计划日天数）。
3. **执行与确认**：每个任务自选「自动下单」或「生成待确认采购单」；单次金额超过上限时自动降级为待确认。
4. **计划性**：采购日历 + 概览统计（本月计划笔数 / 预计支出 / 已执行）。
5. **时间推进模拟器**：演示数据不会自己变，用「推进一天 / 推进七天 / 推进三十天」把市场演化与任务调度一起推动，条件才会被逼到 true。

---

## 1. 关键隔离决策（不许破坏基线）

| 决策 | 理由 |
|---|---|
| **市场时钟与真实时钟解耦**：`sxg:clock` 只驱动「定期购」模块 | 既有页面的倒计时、配送承诺、促销全部用 `Date.now()`；不能动，否则 validate/attack 套件与既有体验全崩 |
| **演化后的价格/库存不写回 `sxg:products`** | 目录是既有页面与 `shop-group`/`product-card` 的数据源，必须保持静态 |
| **订单仍由 mock-api 生成**（新增 `createOrderFromPlan`） | 订单号序列、店铺快照、成交事件、状态机的不变量只允许有一个所有者 |
| **新存储键独立命名空间**：`sxg:plans:* / sxg:plan-*` | 与既有键零冲突；`clearDemoData` 之外不动任何老键 |
| TabBar 五项**顺序不可变** | `constants.js:75` 明确写了顺序不可变；入口走 header 导航 + 个人中心 + 商品详情 |

---

## 2. 数据模型

### 2.1 存储键（新增）

```js
// constants.js 追加
STORAGE_KEYS.plans     = 'sxg:plans',        // 实际键：sxg:plans:{userId}
STORAGE_KEYS.planPending = 'sxg:plan-pending',
STORAGE_KEYS.planLogs  = 'sxg:plan-logs',
STORAGE_KEYS.clock     = 'sxg:clock',        // 全局（不按账号）
storageKey.plans   = (userId) => `sxg:plans:${userId}`;
storageKey.planPending = (userId) => `sxg:plan-pending:${userId}`;
storageKey.planLogs    = (userId) => `sxg:plan-logs:${userId}`;
```

### 2.2 计划时钟 `sxg:clock:{userId}`（**2026-10-11 起改为按账号**）

```js
// 现值（按账号各存一份）
sxg:clock:u-13800138000 = { day: 0, baseTs: 1759..., updatedAt: 1759... }
// 计划当前时刻 = baseTs + day * DAY_MS（DAY_MS = 86400000）

// 旧值（仍然存在时**只作回退初值读取**，不删、不再写）
sxg:clock = { day: 0, baseTs: 1759..., updatedAt: 1759... }
```

- 键名由 `storageKey.clock(userId)` 生成；读取顺序：**按账号键 → 旧全局键 → 「今天 00:00」**。
- `plan-api.js` 是该键的唯一所有者；其它模块（含生产端）一律经它读写。
- 买家端 `advanceClock` / `resetClock` 仍只作用于**当前登录账号**。
- 生产端新增 `advanceAllClocks(days)` / `resetAllClocks()`：枚举**有定期购任务的账号**，
  逐账号推进并用参数化的 `runCheckFor(userId)` 跑检查 —— **不切换登录态**。

### 2.3 PurchasePlan（`sxg:plans:{userId}` → `PurchasePlan[]`）

```js
{
  id: 'PL202610100001',        // 'PL' + yyyyMMdd(UTC+8) + 4 位当日序号
  userId: 'u-13800138000',
  name: '每周囤抽纸',           // 必填，2–20 字
  note: '',                    // 选填，≤60 字
  status: 'active' | 'paused', // 'done' 由一次性任务执行后自动置位
  productId: 'p-1xxx',
  specId: 's-xxx',             // 默认 product.specs[0].id
  qty: 2,                      // 1..QTY_MAX
  schedule: {
    kind: 'weekly' | 'monthly' | 'interval' | 'once',
    weekday: 1..7,             // weekly：1=周一 … 7=周日
    monthDay: 1..28,           // monthly
    everyDays: 7,              // interval
    offsetDays: 0,             // once：相对「计划时钟今天」的天数偏移（0 = 今天），0..365
    hour: 9,                   // 计划时刻（0-23）
    leadDays: 2                // 提前 N 天进入检查窗口（0 = 只在当天检查）
  },
  conditions: {
    mode: 'all' | 'any',       // 默认 all
    items: [ Condition, ... ]  // 空数组 = 无条件（纯定期补货）
  },
  action: 'auto' | 'confirm',
  guards: {
    budgetCents: 50000,        // 单次预算上限（分）；超过 → 强制降级为待确认；0 = 不限
    autoMaxCents: 20000        // 自动下单金额上限（分）；totalCents 超过 → 降级为待确认
  },
  createdAt, updatedAt,
  lastRunAt: number | null,
  nextRunAt: number,           // 计划时钟毫秒
  runCount: 0,
  spentCents: 0,
  lastUnitPriceCents: null,    // 上次采购单价（比价用）
  lastPurchasedAt: null,
  pausedReason: ''
}
```

### 2.4 Condition（判定条件）

条**全部**在商品市场快照上求值；`mode` 决定 all / any。

| kind | 语义 | 运算符 | 值 | 右侧实际量 |
|---|---|---|---|---|
| `price` | 到手价 ≤ 阈值 | `<=` / `<` | cents | `market.priceCents`（含规格差价） |
| `stock` | 库存 ≥ 阈值 / 有货 | `>=` / `in_stock` | 件数 | `market.stock` |
| `rating` | 评分 ≥ 阈值 | `>=` | 0–100 | `product.rating`（好评率 %） |
| `reviewCount` | 评价数 ≥ 阈值 | `>=` | 条数 | `market.reviewCount`（随计划时钟增长） |
| `sinceLastPurchase` | 距上次采购满 N 天 | `>=` | 天 | 计划时钟与 `lastPurchasedAt` 之差；从未采购过 = ∞（成立） |
| `leadDays` | 距计划日 ≤ N 天 | `<=` | 天 | 计划时钟与 `nextRunAt` 之差（天，向上取整） |

```js
{ id: 'c-1', kind: 'price', op: '<=', valueCents: 9900 }
{ id: 'c-2', kind: 'stock', op: 'in_stock' }
{ id: 'c-3', kind: 'rating', op: '>=', value: 95 }
{ id: 'c-4', kind: 'reviewCount', op: '>=', value: 1200 }
{ id: 'c-5', kind: 'sinceLastPurchase', op: '>=', value: 20 }
{ id: 'c-6', kind: 'leadDays', op: '<=', value: 3 }
```

### 2.5 PendingPurchase（`sxg:plan-pending:{userId}`）

```js
{
  id: 'PD202610100001',
  planId, planName,
  productId, specId, title, emoji, specLabel,
  qty, unitPriceCents, totalCents,
  reason: '到手价 ¥89.00 ≤ ¥99.00 · 库存 42 件 ≥ 10',
  matchedSummary: [ { kind, label, ok, actualText, expectText }, ... ],
  clockDay, at,                 // at = 计划时钟毫秒
  status: 'open' | 'confirmed' | 'dismissed'
}
```

### 2.6 PlanLog（`sxg:plan-logs:{userId}`，最多保留 200 条，倒序）

```js
{
  id, clockDay, at,
  planId, planName,
  outcome: 'auto-ordered' | 'pending' | 'skipped' | 'condition-unmet' | 'paused' | 'once-done' | 'catch-up-skipped',
  message: '到手价 ¥89.00 ≤ ¥99.00，已自动下单 SO202610100003',
  totalCents: 8900 | null,
  orderId: 'SO...' | null
}
```

---

## 3. 模块与冻结 API

### 3.1 `src/js/core/plan.js`（纯函数，零副作用，Node 可直接 import）

```js
export const PLAN_LIMITS = { NAME_MIN: 2, NAME_MAX: 20, NOTE_MAX: 60, QTY_MAX: 99, MAX_PLANS: 20,
                             MAX_CONDITIONS: 6, LEAD_DAYS_MAX: 14, GRACE_DAYS: 3, CATCH_UP_MAX: 12 };
export const SCHEDULE_KINDS = { weekly:'每周', monthly:'每月', interval:'每隔 N 天', once:'指定日期' };
export const CONDITION_KINDS = { price, stock, rating, reviewCount, sinceLastPurchase, leadDays };
export const WEEKDAY_LABELS = ['周一','周二','周三','周四','周五','周六','周日'];

export function createEmptyPlan(userId, overrides = {}) -> PurchasePlan
export function validatePlan(plan) -> null | { field, message }      // 与 validators 的 {ok,message} 风格一致，返回 null 表示通过
export function normalizePlan(plan) -> PurchasePlan                  // 裁剪字符串、夹取数值、去重条件
export function planIdOf(now, sequence) -> 'PL202610100001'
export function pendingIdOf(now, sequence) -> 'PD202610100001'

export function computeNextRun(plan, afterTs) -> number              // 严格 > afterTs
export function runWindow(plan) -> { start, end }                    // [nextRunAt-leadDays*DAY, nextRunAt+GRACE_DAYS*DAY]
export function isDue(plan, nowTs) -> boolean
export function scheduleText(plan) -> string                         // '每周三 09:00 · 提前 2 天检查'
export function conditionText(condition) -> string                   // '到手价 ≤ ¥99.00'
export function conditionLabel(kind) -> string
export function planSummaryText(plan) -> string                      // '每周 2 件 · 2 个条件 · 满足后自动下单'
```

### 3.2 `src/js/core/market.js`（确定性市场演化，纯函数）

```js
export const DAY_MS = 86400000;
export function clockNow(clock) -> number                            // baseTs + day*DAY_MS
export function clockDateText(clock) -> string                       // '2026-10-10 周六'
export function createClock(baseTs) -> { day: 0, baseTs, updatedAt }
export function marketSnapshot(product, { day, specId, lastPurchasedAt }) -> {
  productId, specId, day,
  priceCents,        // 到手价（含规格差价）
  listPriceCents,    // 目录价（含规格差价）
  originPriceCents,
  discountRate,      // priceCents / originPriceCents，两位小数
  stock, inStock,    // boolean
  rating, reviewCount, sales,
  priceDeltaCents    // priceCents - listPriceCents（相对目录价涨跌）
}
export function priceSeries(product, { day, days = 14, specId }) -> [{ day, priceCents }]
export function hashCode(text) -> number                             // fnv1a 32 位
```

**确定性规则（必须逐条实现，测试会断言）**

- `seed = hash(productId + '#' + specId)`
- 伪随机：`rand(seed, d) = mulberry32(seed ^ (d * 2654435761))`，返回 `[0,1)`
- 价格：`base = product.priceCents`；`amp = max(100, round((originPriceCents - base) * 0.35))`；
  `wave = sin((d + seed % 97) / 7 * 2π) * amp * 0.5 + (rand(seed,d) - 0.5) * amp * 0.6`；
  `price = clamp(round(base + wave), floor(base*0.55), originPriceCents)`
- 库存：`s0 = product.stock`；若 `rand(seed, d+31) < 0.12` → `stock = 0`；
  否则 `stock = clamp(round(s0 * (0.35 + 1.3 * rand(seed, d+7))), 1, s0 * 2)`
- 评价数：`reviewCount = product.reviewCount + round(d * 1.7 * (0.6 + 0.8 * rand(seed, 2)))`
- **同一天同一商品必须返回同一结果**（无状态、可重算；不得读写 storage、不得用 Date.now()）

### 3.3 `src/js/core/plan-engine.js`（纯函数：调度 + 条件求值 + 决策）

```js
export function evaluateCondition(condition, context) -> { condition, ok, actualText, expectText, label }
export function evaluateConditions(plan, context) -> { ok, results[], matchedText }
export function decide({ plan, context, unitPriceCents }) -> {
  planId, planName, due, windowHit, matched, results[],
  action: 'auto' | 'confirm' | 'skip',
  skipReason: '' | 'condition-unmet' | 'paused' | 'out-of-stock' | 'budget-exceeded',
  qty, unitPriceCents, totalCents, message
}
export function planCycle(plan, { fromTs, toTs, marketAt }) -> Decision[]   // 补跑：逐周期评估
export function duePlans(plans, nowTs) -> PurchasePlan[]                    // 窗口命中（含过期未跑）的任务
```

`context` 结构（由调用方组装，engine 不碰 storage）：

```js
{ nowTs, day, product, market, plan, lastPurchasedAt }
```

**决策优先级（写死在 `decide` 里，测试会断言）**

1. `plan.status !== 'active'` → `skip / paused`
2. 无货（`market.inStock === false`）→ `skip / out-of-stock`（即便条件里没写库存，也不许下单）
3. 条件不满足 → `skip / condition-unmet`
4. `guards.budgetCents > 0 && totalCents > budgetCents` → `skip / budget-exceeded`
5. `plan.action === 'auto' && (autoMaxCents === 0 || totalCents <= autoMaxCents)` → `auto`
6. 其余 → `confirm`

### 3.4 `src/js/api/plan-api.js`（唯一写库入口，返回 `{ok,data,error}` 信封）

> 与 mock-api 同契约：`ok()` / `fail()`，**失败 resolve 不 throw**；需登录的方法用 `requireUser()` 同款守卫。

```js
getClock()            -> { clock, nowTs, dateText, day }
advanceClock(days)    -> { clock, ranCheck }      // 推进后立刻跑一次 runCheck
resetClock()          -> { clock }
getOverview()         -> { clock, plans, pending, logs, stats, calendar }
   // stats: { activeCount, pausedCount, pendingCount, monthPlannedCount, monthPlannedCents,
   //          monthDoneCount, monthSpentCents, autoCount, confirmCount }
   // calendar: [{ day, dateText, items:[{planId, planName, title, qty, status:'planned'|'done'|'missed'}] }]
getPlan(planId)       -> { plan } | fail(PLAN_NOT_FOUND)
savePlan(draft)       -> { plan }                 // 无 id → 新建；有 id → 更新（不覆盖 userId/统计字段）
deletePlan(planId)    -> { removed: true }
setPlanStatus(planId, status) -> { plan }
simulate(draft)       -> { decision }             // 试算，不落库、不记日志
runCheck(options)     -> { ran: true, executed:[], pendings:[], skipped:[], logs:[], catchUpCount }   // options: { catchUp = true }
confirmPending(pendingId) -> { order, pending }
dismissPending(pendingId) -> { pending }
addFromProduct({ productId, specId, qty, name })  -> { plan }   // 商品详情页「加入定期采购」一键建任务
planCount()           -> { activeCount, pendingCount }          // 供导航角标
recommendDraft(productId) -> { draft }             // 详情页用：按商品生成一份默认任务草案
```

### 3.5 `src/js/api/mock-api.js` 追加（唯一改动点）

```js
export async function createOrderFromPlan(params = {}) -> ok({ order })
// params: { items:[{productId,specId,qty,unitPriceCents}], receiver?, source:{planId,planName}, note? }
// 约束：仍走 requireUser()、validateReceiver()、buildOrderId 当日序号、店铺快照、appendDealEvents；
//      订单 status = paid，追加 source 字段（既有 createOrder 不写 source，保持零影响）
```

---

## 4. 路由与页面契约

### 4.1 新路由（两个）

| name | path | pageId | file | requiresAuth | 说明 |
|---|---|---|---|---|---|
| `plans` | `/plans` | `page-plans` | `plans.js` | true | 定期购主页 |
| `planEdit` | `/plans/edit` | `page-plan-edit` | `plan-editor.js` | true | 新建 / 编辑任务（`?id=PL...` 编辑，`?productId=&specId=` 预填） |

`/plans/edit` 必须排在 `/plans` 之后注册（`matchPath` 按段数精确匹配，`/plans/edit` 是两段，不冲突，但保持顺序可读）。
两页都要加入 `PROTECTED_ROUTES`、`ROUTE_NAMES`、`ROUTE_TABLE`、`main.js` 的 `PAGE_LOADERS`。

### 4.2 入口

- `components/header.js` 桌面导航：在既有 3 项后追加 `{ name:'plans', hash:'#/plans', label:'定期购' }`，当前页高亮。
- `pages/profile.js`：新增入口卡「我的定期采购」（显示进行中任务数与待确认数，点击进 `#/plans`）。
- `pages/product-detail.js`：操作区新增次按钮「加入定期采购」→ `plan-api.addFromProduct` → 成功 toast + 跳 `#/plans`。

### 4.3 `plans.js` 页面结构（DOM 契约，测试与 CSS 都依赖）

```
.page__content.plans-page[data-role="plans-page"]
├─ .plans-hero            计划时钟：data-role="clock-day" / "clock-date"
│   └─ [data-action="advance-day"|"advance-week"|"advance-month"|"reset-clock"|"run-check"]
├─ .plans-stats           概览卡：.plans-stat[data-stat="active|pending|monthPlanned|monthSpent"]（值放 .plans-stat__value）
├─ .plans-pending         data-role="pending-list"；空态用 emptyState
│   └─ [data-action="confirm-pending"][data-id] / [data-action="dismiss-pending"][data-id]
├─ .plans-calendar        data-role="calendar"；.plans-cal__day[data-day][data-status="planned|done|missed|today"]
├─ .plans-list            data-role="plan-list"
│   └─ .plan-card[data-id]
│       ├─ [data-action="toggle-plan"][data-id]（暂停/启用）
│       ├─ [data-action="edit-plan"][data-id] → #/plans/edit?id=
│       ├─ [data-action="run-plan"][data-id]（立即试跑这一条）
│       └─ [data-action="delete-plan"][data-id]（走 modal.confirm）
└─ .plans-logs            data-role="log-list"
```

空态必须真的可达（找不到任务时显示 emptyState + 「新建任务」按钮 `[data-action="new-plan"]` → `#/plans/edit`）。

### 4.4 `plan-editor.js` 页面结构

```
.page__content.plan-edit-page[data-role="plan-edit"]
├─ 商品选择区（已选商品卡 / [data-action="pick-product"] 打开搜索弹层）
│   弹层：[data-role="product-picker"]，输入 → api.searchProducts → 列表项 [data-action="choose-product"][data-id]
├─ 计划表单（field.js 的 renderField）：name / qty / 周期类型 [data-action="schedule-kind"][data-kind] /
│   weekday / monthDay / everyDays / hour / leadDays
├─ 条件构建器：[data-role="condition-list"]，每行 .condition-row[data-index]
│   ├─ 参数下拉 [data-action="cond-kind"][data-index]（6 种）
│   ├─ 运算符 [data-action="cond-op"][data-index]
│   ├─ 阈值输入 [data-action="cond-value"][data-index]
│   └─ [data-action="remove-condition"][data-index]
│   [data-action="add-condition"]；[data-action="cond-mode"][data-mode="all|any"]
├─ 动作与预算：action 单选 [data-action="action"][data-value="auto|confirm"] / budgetCents / autoMaxCents
├─ [data-action="simulate"] 试算 → 结果区 [data-role="simulate-result"]（逐条显示条件 ok/实际值/期望值）
├─ [data-action="save"] 保存 → 回 #/plans；[data-action="cancel"] 取消
└─ 校验错误：逐字段 [data-error-for="字段名"]，用 field.setFieldError 风格
```

---

## 5. 市场时钟与「把条件逼到 true」

- 页面必须能一键把时钟推到条件成立：`advance-day` / `advance-week` / `advance-month`。
- 推进后**立刻** `runCheck({ catchUp: true })`，逐周期补跑（每周期最多 `CATCH_UP_MAX = 12` 笔），
  记录里 outcome 标 `auto-ordered` / `pending` / `condition-unmet`。
- 补跑时每个周期使用**该周期截止日**的市场快照与当时的 `lastPurchasedAt` 状态（不得用「当前」快照回溯过去）。
- 验收必须包含一次「条件从未满足 → 推进 N 天后成立 → 自动下单」的完整证据链（`sop-force-the-guard-true`）。

---

## 6. 既有约束（实现时必须遵守）

1. `src/js/core/*` 顶层**不得**访问 `window / document / localStorage`（api 层才允许）。
2. 页面模块 = `export function render(pageParams, ctx) -> HTMLElement`（纯函数）+ `export function mount(el, pageParams, ctx) -> cleanup`。
3. 事件一律在页面根上委托：`on(page, 'click', ...)` + `event.target.closest('[data-action="…"]')`。
4. `store.select` 返回解绑函数，必须在 cleanup 里调用。
5. 样式只写入 `src/styles/pages-plan.css`（新文件，插在 `pages.css` 之后、`responsive.css` 之前），
   **不改** `pages.css` / `pages-member.css` / `responsive.css`。
6. 新增文件必须同时登记进 `tools/build-exe.mjs` 之外的打包清单：`tools/make-dist.mjs` 的 `CORE_DIRS=['src']` 自动覆盖；
   但 `index.html` 的 CSS `<link>` 与 `main.js` 的 `PAGE_LOADERS`、`constants.js` 的 `ROUTE_TABLE` 三处必须同步。
7. `.bat` 必须 GBK + CRLF；`.ps1` 必须 UTF-8 + BOM（本分支未新增 .ps1）。

---

## 7. 实现偏差记录（代码 vs 本文档，以代码为准）

实现过程中对本文档做了以下**有意的修正**，逐条留痕（时间：2026-10-10）：

| # | 文档原写法 | 实际实现 | 原因 |
|---|---|---|---|
| D1 | `schedule` 含 `atDay`（一次性任务用） | 一次性任务用 `schedule.offsetDays`（相对计划时钟今天的天数），建任务时由 `plan-api.firstRunAt` 换算成绝对 `nextRunAt`；`computeNextRun` 对 `once` 返回 `Infinity`，落库时写 `null` | plan.js 是纯函数、不知道时钟 `baseTs`，把相对天数存进模型反而要回读全局时钟。**注意**：`offsetDays` 必须进 `normalizePlan` 的白名单，否则会被静默丢弃、让「指定日期」退化成「今天」——已由 `tools/plan-check.mjs` 的一次性任务断言锁死 |
| D2 | 间隔型「每隔 N 天」按 `startOfDay + hour` 对齐 | 间隔型从**上次执行时刻**起算 N 天（首次执行 = 建任务当下，立即到期） | 整点对齐会让「推进一天」在日界上偏一天（测试抓到：订单出现在达标日的次日） |
| D3 | `nextRunAt` 用 `Infinity` 表示无后续周期 | 落库一律写 `null`（`Infinity` 经 `JSON.stringify` 会变成 `null`，反而更危险的是 `Number(null) === 0` 被误判成「已到期」） | `plan-engine.planCycle` 已显式拒绝 `null/undefined` |
| D4 | 市场演化的随机种子含 `specId` | 种子只用 `productId` | 否则同商品不同规格的价差会漂移；现在价差恒等于规格差价（有断言） |
| D5 | 振幅 `=(origin-price)*0.35` | 再取 `max(..., base*0.12)` | 原式对「原价与售价接近」的商品带宽太窄，导致「便宜 5% 再买」永远触发不了 |
| D6 | `recommendDraft` 阈值 = 当前市价 × 95% | 阈值 = 满足可达性的值：先取 95%，若未来 90 天最低价仍高于它，就放宽到「最低价向上取整到角」并保证 `≤ 今天 − 1 分` | 阈值必须 ≥ 未来最低价才会被触发，且必须 < 今天才不至于一建任务就下单（逐商品断言） |
| D7 | `validatePlan` 在 `normalizePlan` 之后跑 | 先校验原始输入、再归一化 | 原来 `qty: 0` 会被归一化悄悄「修好」成 1 并写库，非法输入必须被拒绝 |
| D8 | 方案里 `confirmPending` 直接调 `createOrder` | 新增 `mock-api.createOrderFromPlan` | 计划采购不经过购物车，但仍须共用订单号序列 / 店铺快照 / 成交事件 / 状态机不变量 |
| D9 | 未规定计划任务订单的时间戳 | 计划生成的订单用**计划时钟**时间（`params.at`），因此订单日期与「推进到第 N 天」一致 | 让订单页与定期购页的时间线自洽可解释 |

### D10（2026-10-11）· 计划时钟由「全局单键」改为「按账号各存一份」

- **原写法**：时钟是全局单键 `sxg:clock`（所有账号共用一个模拟日期），而 `runCheck` 只读
  **当前登录账号**的 `sxg:plans:<userId>`。
- **改法**：新增 `storageKey.clock(userId)` → `sxg:clock:<userId>`，读写全在 `plan-api.js`：
  `readClock(userId)` 按「按账号键 → 旧全局键（只读回退）→ 今天 00:00」取值，`writeClock(userId, …)`
  **只写按账号键**。旧全局键保留、不删、不再写（不写删除用户数据的迁移）。
  买家端 `advanceClock` / `resetClock` 语义不变（仍只动自己）；
  新增 `advanceAllClocks(days)` / `resetAllClocks()` 给生产端用（见 docs/10 §7）。
- **原因（用户拍板）**：`DESIGN-GAP-07` —— 以生产经理身份推进时钟时，时间动了、但只检查了他自己（0 个任务），
  于是一笔订单都不产生；而生产端本来就是「读所有账号订单」的全局视角，时间却被一个全局单例绑住。
  用户裁定「时间按账号各存一份，不要全局单例」+「生产端时钟条推进全部账号的时间」。
- **连带加固（同一轮）**：`mock-api.createOrderFromPlan` 新增可选 `params.ownerUserId`，
  把订单记到**指定账号**名下；`plan-api.runCheckFor(userId)` 用它替别的账号下单 ——
  **全程不切换登录态、不改 session、不以他人身份登录**（探针断言 session 的 userId 前后不变）。
  注意该函数里「读订单/算当日序号」也必须用**归属账号**（不是会话账号），
  否则会把会话账号的订单叠进归属账号的数组（修复过程中实际踩到过，已加注释钉住）。

