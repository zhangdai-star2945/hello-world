# 生产端（Factory）设计 —— v1.0 已确认

> 状态：**已确认，可作为实现契约**（三项待定已在 §11 落定）。
> 归属：与「定期购」**同一个系统**（同一套源码 / 同一个 SPA / 同一个交付 exe 与未来的 apk）。
> 前身 `10-factory-design-draft.md` 已由本文取代。

---

## 1. 定位

生产端是同一系统内的**新页面族**，服务对象是**生产经理**。它消费定期购产生的订单，
把「卖出去的东西」变成「要生产的东西」，并在完工后把成品**入库回写库存**，
从而反哺定期购的「库存 / 到货」条件 —— 形成闭环。

**它解决什么**：定期购让采购自动化了，但订单只是"要货"；生产端回答"这些货从哪来、什么时候做、做多少"，
并让生产经理**按库存情况调整生产计划与采购计划**（用户原话）。

---

## 2. 核心链路：3 → 2 → 1

```
 [定期购] 自动下单 / 用户确认下单
        │
        ▼
 ① 阶段 3 · 订单行（OrderLine）        ← 平台侧「流式接收」，最细粒度：一单多商品 = 多行
        │   无人操作时也会持续流入
        │   ★ 接收（ingestOrders）时立即整合，不需要任何人点击 ★
        ▼
 ② 阶段 2 · 按订单任务（OrderTask）    ← 公司端**接收即整合**；**无人工作时，订单就停在这里**
        │
        │   ★ 生产经理点「生成生产任务」★
        ▼
 ③ 阶段 1 · 生产批次（ProductBatch）   ← 程序把 2 聚合为 1：同商品多单合并成一个批次
        │   这是**最终结果**，供生产经理按库存调整生产 / 采购计划
        ▼
 ④ 排产 → 生产中 → 完工（录入良品 / 不良品）
        │
        ▼
 ⑤ 完工入库 → 回写商品库存 → 反哺定期购「库存 / 到货」条件（闭环）
```

**为什么必须"点一下才聚合到阶段 1"**：阶段 2 是订单的**静息态**，保留「哪个订单要什么」的原始对应关系，
便于按订单追溯与调整；阶段 1 是**生产视角的合并结果**，牺牲订单粒度换取生产效率。
两者之间由人（生产经理）决定何时合并。

**3 → 2 与 2 → 1 的分界（用户口径原文）**：「平台处理，流式接收 3，然后到公司端，整合成 2，
即无人工作时，订单停留在 2 阶段，有人点击生成生产任务时，输出为 1」。
因此 **3 → 2 是接收时自动完成的**（`ingestOrders()`，与是否有人点击无关），
**2 → 1 才需要人点一下**（`generateTasks()`）。两个函数各管一段，互不代劳。

**静息态可观察**：不点任何按钮时，`sxg:factory:tasks` 里就有 `pooled` 任务，
概览的 `pooledTasks > 0`，订单行状态为 `grouped`（`streamedLines === 0`）。

---

## 3. 角色与入口（已确认）

| 项 | 设计 |
|---|---|
| 角色 | 用户对象新增 `role: 'shopper' \| 'factory'`（默认 `shopper`；老用户无该字段按 `shopper` 处理，向后兼容） |
| **演示账号** | **新增 `13700137000 / Sxg12345`**（生产经理，资料已完善）—— 与既有 `13800138000`（完善）、`13900139000`（未完善）并列 |
| **一键切换** | 个人中心提供「切换到生产经理视角 / 切回买家视角」，写回用户记录（演示友好） |
| 入口 | ① 桌面 header 导航「生产端」 ② 移动端顶栏图标入口 ③ 个人中心「生产管理」卡片 —— **三者均仅生产经理可见** |
| 守卫 | `#/factory*`：`requiresAuth: true` + 新增 `requiresRole: 'factory'`；非生产经理访问 → 重定向首页 + toast「该功能仅生产经理可用」 |
| **数据范围** | **全局视角**：读取**所有账号**的订单（工厂接单，不可能只看自己那单） |

---

## 4. 数据模型

### 4.1 阶段 3 · 订单行 `OrderLine` → `sxg:factory:lines`

```js
{
  lineId: 'OL202610110001',        // 'OL' + yyyyMMdd(UTC+8) + 4 位日序
  orderId: 'SO202610100001',       // 来源订单（可反查订单页）
  orderAt: 1791...,                // 订单创建时间（计划时钟时间线）
  userId: 'u-13800138000',         // 下单人（工厂需要知道是谁的单）
  source: 'plan' | 'manual',       // 定期购自动下单 / 手动下单
  planName: '五常大米 · 到价再囤',   // source=plan 时有
  productId: 'p-1004', specId: 's-5jin',
  title: '五常大米 稻花香2号', emoji: '🌾', specLabel: '5kg',
  qty: 2,
  unitPriceCents: 6546, lineTotalCents: 13092,
  receivedAt: 1791...,              // 流入生产端的时间
  status: 'streamed'                // streamed → grouped（已被整合进按订单任务）
}
```

### 4.2 阶段 2 · 按订单任务 `OrderTask` → `sxg:factory:tasks`

```js
{
  taskId: 'PT202610110001',        // 'PT' + yyyyMMdd + 4 位日序
  orderId: 'SO202610100001',
  orderAt, userId, source, planName,
  items: [ { productId, specId, title, emoji, specLabel, qty, lineId } ],   // 该订单的行快照
  qtyTotal: 3,
  dueAt: 1791...,                  // 交货期 = orderAt + DELIVERY_LEAD_DAYS
  status: 'pooled' | 'aggregated' | 'canceled',
  createdAt, aggregatedAt: null,
}
```

> **静息态**：`pooled`。没有人工点击「生成」时，数据永远停在这里。

### 4.3 阶段 1 · 生产批次 `ProductBatch` → `sxg:factory:batches`

```js
{
  batchId: 'PB202610110001',       // 'PB' + yyyyMMdd + 4 位日序
  productId: 'p-1004', specId: 's-5jin',
  title: '五常大米 稻花香2号', emoji: '🌾', specLabel: '5kg',
  qty: 5,                          // = 合并的所有订单行数量之和
  sources: [                        // 来源溯源
    { orderId: 'SO202610100001', taskId: 'PT...001', qty: 2, userId: 'u-138...', sourceUserId: 'u-138...' },
    { orderId: 'SO202610110002', taskId: 'PT...002', qty: 3, userId: 'u-139...', sourceUserId: 'u-139...' },
  ],                                // sourceUserId：下单人（展示层据此现拼 userName，见 §7）
  dueAt: 1791...,                  // 取来源中**最早**的交货期
  status: 'queued' | 'running' | 'done' | 'canceled',
  startedAt: null, completedAt: null,
  reports: [                        // 分批报工流水（草稿）；见 §4.5
    { seq: 1, at: 1791..., goodQty: 9, defectQty: 0, note: '第一批 9 件已过检' },
  ],
  goodQty: null, defectQty: null,   // 完工录入；goodQty + defectQty === qty（含报工累计）
  restockedQty: null,               // 实际入库量（= 累计良品）
  createdAt, updatedAt,
}
```

### 4.5 分批报工 `batch.reports`（草稿，**不入库**）

> 需求原话：「允许第一次生产后良品不足时，可以临时保存数据，第二次良品充足后，再填写信息，一起提交」。

```js
// batch.reports 的每一项
{ seq: 1, at: 1791..., goodQty: 9, defectQty: 0, note: '' }
```

- **派生量**（`reportSummary`，纯函数，兼容没有 `reports` 字段的老批次）：
  `reportedGood` / `reportedDefect` / `reportedTotal = 两者之和` / `remaining = qty − reportedTotal`。
- **报工只写草稿**：`reportBatch()` 追加一条流水，批次**保持 `running`**，**库存完全不动**。
- **「一起提交」= 最终结批时一次性入库**：`remaining === 0`（或剩余量被补齐）后点「确认完工入库」，
  此时才把**累计良品**一次性 `adjustProductStock`。因此取消批次**无需回滚库存** —— 报工期间本就没入库。
- **禁止超报**：单次 `goodQty + defectQty` 必须 > 0 且 ≤ `remaining`，否则拒绝（见 §7 错误码）。
- **撤销**：`undoBatchReport()` 只弹出**最后一条**流水（草稿操作，不涉及库存）；未结批才允许。
- 上限：单批次最多保留 `PRODUCTION_LIMITS.MAX_BATCH_REPORTS = 200` 条流水。
- **审计**：每次报工 / 撤销都写 `sxg:factory:logs`（含时间、良品、不良、累计与还差多少）。

### 4.4 统计 `FactoryStats`

```js
{
  streamedLines,              // 阶段 3 待整合行数
  pooledTasks, pooledQty,     // 阶段 2 静息态
  queuedBatches, queuedQty,   // 阶段 1 待排产
  runningBatches, runningQty,
  doneToday, doneQty,
  goodTotal, defectTotal, restockedQty, batchCount,
}
```

---

## 5. 状态机（硬校验，非法流转一律拒绝）

```
ProductBatch:                     OrderTask:
  queued ──start──▶ running         pooled ──generate──▶ aggregated
    │  │              │             pooled ──cancel────▶ canceled
    │  └──cancel──▶ canceled ◀──cancel──┘        （aggregated / canceled 为终态）
    └────complete（仅 running 可完工）────▶ done
```
- 合法：`queued→running`、`queued→canceled`、`running→done`、`running→canceled`、`pooled→aggregated`、`pooled→canceled`
- 非法（拒绝）：`queued→done`、`done→*`、`canceled→*`、`aggregated→pooled`

---

## 6. 规则细节

| 规则 | 定义 |
|---|---|
| 交货期 | `dueAt = orderAt + DELIVERY_LEAD_DAYS`（默认 7 天，计划时钟时间线）；批次取来源中最早者 |
| 聚合键 | `productId + specId`（同商品不同规格**不合并**） |
| 聚合守恒 | 批次 `qty` **必须等于**来源行数量之和（断言锁死） |
| 聚合幂等 | 已 `aggregated` 的任务不再参与；重复点「生成」不产生重复批次 |
| 完工校验 | `goodQty + defectQty === qty` 且二者 ≥ 0；否则拒绝并高亮字段 |
| 入库量 | 只入良品：`restockedQty = goodQty` |
| 库存回写 | 经 mock-api **新增单一入口** `adjustProductStock(productId, delta)` 写 `sxg:products.stock`；生产端不直接写商品数据 |
| 库存下限 | 回写后 `stock` 不得为负（按 0 处理并记日志） |

---

## 7. 接口清单 `src/js/api/production-api.js`

> 与既有 api 同契约：`{ ok, data, error }`，**失败 resolve 不 throw**；未登录 `UNAUTHORIZED`；非生产经理 `FORBIDDEN`。

| 方法 | 作用 |
|---|---|
| `ingestOrders()` | **流式接收**：扫描全部订单，把未流入的订单行写入阶段 3，并**立即整合为阶段 2 的按订单任务（`pooled`）**，对应订单行置 `grouped`。**幂等**：去重键 `orderId\|sourceLineId` 记在独立索引 `sxg:factory:ingested`（不依赖会被 `MAX_LINES` 截断的行表）。返回 `{ added, lines, createdTasks, tasks }` |
| `getOverview()` | 一次返回三段数据 + 统计；展示层额外挂 `userName`（下单人标签，见下） |
| `generateTasks()` | ★「生成生产任务」：**只做 2 → 1** —— 把阶段 2 `pooled` 任务聚合为阶段 1 批次，不再负责 3 → 2 整合（故返回的 `createdTasks` 恒为 0）。**原子性**：先构造并 `validateBatch` 全量校验，任一失败 → `INVALID_BATCH` 且不写任何存储（行 / 任务 / 批次 / 日志 / 计数器零改动） |
| `startBatch(batchId)` | 开工：`queued → running` |
| `reportBatch(batchId, { goodQty, defectQty, note })` | **分批报工（草稿）**：追加一条流水，批次保持 `running`，**不入库、不结批**。校验：非整数 / 负数 → `INVALID_COMPLETION`；全零或超报 → `INVALID_REPORT`；非 running → `INVALID_TRANSITION`。返回 `{ batch, report, progress }` |
| `undoBatchReport(batchId)` | **撤销最后一次报工**（只弹流水，草稿操作，不动库存）；无流水 → `NOTHING_TO_UNDO`；非 running → `INVALID_TRANSITION` |
| `completeBatch(batchId, { goodQty, defectQty })` | 完工 + **入库回写库存**。入参是**「本次还要追加的件数」**：无报工流水时即全量（老行为，`goodQty + defectQty === qty` 直接完工入库，**行为与本次改动前完全一致**）；有流水时即剩余量，与累计流水相加后必须等于 `qty`，入库量 = **累计良品** |
| `cancelBatch(batchId)` | 取消（queued / running） |
| `getBatchSources(batchId)` | 来源订单溯源 |
| `setFactoryRole(on)` | 角色一键切换（写回用户记录） |
| `clearFactoryData()` | 清空生产端数据（演示重置；含去重索引与 id 计数器） |

**计划时钟**：生产端顶部时钟条（`第 N 天 · 日期`）显示的是**多账号视角**。时钟自 2026-10-11 起
**按账号各存一份**（`sxg:clock:<userId>`，见 docs/09 §2.2），所以各账号的「第 N 天」可能不同：

| 情况 | 主显示（`[data-role="clock-day"]`） | 补充（`[data-role="clock-date"]`） |
|---|---|---|
| 有任务的账号天数一致 | `第 30 天` | `2026-11-10 周二` |
| 有任务的账号天数不同 | `第 0–30 天` | `2 个账号有任务 · 老周 第 0 天 · 小林 第 30 天` |
| 没有任何账号有任务 | `第 N 天` | `本账号（老周/137****7000）· 暂无账号有定期购任务` |

- **口径以「有定期购任务的账号」为准**（`scope: 'withPlans'`）：没有任务的账号永远停在第 0 天，
  算进来会让范围永远从 0 开始、失去信息量。一个任务都没有时才退化为 `selfOnly` 并**明确标注「本账号」**。
- 逐账号明细同时放进 `title`（悬停可看全部），副行只预览前 3 个。
- 「当前登录账号自己的天数」降级为次要信息（`clock.own`），不再作为主显示 ——
  否则会出现「toast 说推进了 30 天，时钟条还写着第 0 天」的自相矛盾（用户实测反馈）。

- **推进**：`planApi.advanceAllClocks(n)` —— 枚举**有定期购任务的账号**，逐账号推进其时钟
  **并跑该账号的检查**；随后生产端再 `ingestOrders()` 拉新订单、刷新概览。
  **全程不切换登录态**：检查用参数化的 `runCheckFor(userId)`，下单用 `createOrderFromPlan({ ownerUserId })`
  把订单记到**任务所属账号**名下（会话的 `userId` 前后不变）。
- **重置**：按钮文案「重置全部时钟」，点击后弹二次确认并写明「把所有有定期购任务的账号归零」，
  等价 `planApi.resetAllClocks()`；不动各账号的任务与已生成订单，也不回滚库存。
- **反馈必须如实**：toast 汇报 `已推进 N 天 · 覆盖 M 个账号 / X 笔订单 / Y 笔待确认`；
  `M === 0` 或 `X === Y === 0` 都要说明原因（例如「当前没有账号存在定期购任务」），**不许静默**。
  刷新概览用 `load({ quiet: true })`，避免「收到 N 条订单行」把这次汇报覆盖掉。
- `getOverview()` 给多账号形态：`clock: { day, dayMin, dayMax, uniform, accountCount, perAccount, dateText }`，
  另有扁平字段 `clockDay / clockDayMin / clockDayMax / clockUniform / clockAccountCount / clockText`。
  生产端**不使用** `planApi.advanceClock`（那是买家端「只推进自己账号」的入口）。

**存储键**（**全局**，不按账号隔离 —— 工厂是全局视角）：
`sxg:factory:lines`、`sxg:factory:tasks`、`sxg:factory:batches`、`sxg:factory:logs`、`sxg:factory:ingested`、`sxg:factory:sequence`

- `sxg:factory:ingested`：流式接收去重索引（`orderId|sourceLineId` 短字符串数组），上限
  `PRODUCTION_LIMITS.MAX_INGESTED = 20000`。它 20000 条约 1.5 MB，远低于 localStorage 通常 5 MB 配额，
  且是 `MAX_LINES = 500` 的 40 倍 —— 超过后只丢最旧记录，而那时对应订单行早已被行表窗口淘汰。
- `sxg:factory:sequence`：`{ line, task, batch }` **持久化单调计数器**（id 序号不再取表长度，
  否则行表被截断后计数回退会让 `lineId` 复用）。
- **id 永不复用**：`nextSeq = max(计数器, 当前表长) + 1`，即使计数器键被清掉也不会与现存 id 撞号。

**来源溯源与下单人（修复 D）**：批次 `sources` 每项含 `orderId / taskId / qty / userId / sourceUserId / dueAt`。
`orderId` 是按账号按日编号的，**同一自然日两个账号会拿到同一个订单号**（既有生成逻辑不改），
因此展示层在「来源订单」等处补上**下单人标签**：`昵称 + 掩码手机号`，形如 `SO202610100001 · 下单人 小林/138****8000`
（昵称为空时只显示 `139****9000`）。该标签**只在 `getOverview()` 的展示层按 `userId` 现查现拼，不落库**，
避免手机号（哪怕掩码）散落到生产端的全局键里。

---

## 8. 页面结构（DOM 契约）

```
.page__content.factory-page[data-role="factory-page"]
├─ .factory-clock                        ⓪ 计划时钟条（页面顶部；读 sxg:clock，写入经 plan-api）
│   ├─ [data-role="clock-day"]           第 N 天
│   ├─ [data-role="clock-date"]          2026-10-10 周六
│   └─ [data-action="advance-day|advance-week|advance-month|reset-clock"]
├─ .factory-overview                     概览统计
│   └─ .factory-stat[data-stat="streamed|pooled|queued|running|doneToday|restocked"]
├─ .factory-pipeline                     3→2→1 流水线可视化
│   └─ .factory-stage[data-stage="3|2|1"]  各阶段数量 + 箭头 + 「生成」按钮位于 2→1 之间
├─ .factory-stream                       ① 阶段 3：流入的订单行
│   ├─ [data-action="ingest-orders"]      手动「接收新订单」按钮
│   └─ [data-role="line-list"] > .factory-line[data-id][data-status="streamed|grouped"]
├─ .factory-pool                         ② 阶段 2：静息态待确认池（按订单）
│   ├─ [data-action="generate-tasks"]     ★ 主按钮「生成生产任务」
│   └─ [data-role="pool-list"] > .factory-task[data-id]
└─ .factory-batches                      ③ 阶段 1：生产批次（按商品合并）
    ├─ [data-action="filter-status"][data-value="all|queued|running|done|canceled"]
    └─ [data-role="batch-list"] > .factory-batch[data-id][data-status]
        ├─ 数量 / 交货期 / 来源订单数 / 状态标签
        ├─ [data-action="view-sources"][data-id]    展开来源订单
        ├─ [data-role="report-progress"]           报工进度「已报 9/10 · 还差 1 件」（有流水时才渲染）
        ├─ [data-action="start-batch"][data-id]     开工
        ├─ [data-action="report-batch"][data-id]    报工（running 且 remaining>0）
        ├─ [data-action="undo-report"][data-id]     撤销上次报工（有流水且未结批）
        ├─ [data-action="complete-batch"][data-id]  完工：remaining>0 显示「完工入库」，
        │                                            remaining===0 显示「确认完工入库」
        └─ [data-action="cancel-batch"][data-id]    取消（modal.confirm）
```

- 完工弹层（`.factory-complete`）文案要点（用户踩过坑：商品叫「200g×12 盒」而计划数量是「1 件」，把 12 填进了良品数）：
  - 计划数量写成 `计划数量 1 件（规格：12 盒/件，合计 12 盒）`（`completionPlanText()`）
  - 输入框标签带单位：`良品数（件）` / `不良品数（件）`
  - **实时差额提示**（`.factory-complete__diff[data-role="complete-diff"|"report-diff"]`）：还差 N 件 / 超出 N 件 /
    已报满「无需再追加」；差额不为 0 时确认按钮置灰（不再等提交后才报错）
- 页面契约：`render(pageParams, ctx)` 纯函数 + `mount(el, pageParams, ctx)` 返回 cleanup；事件在页面根**委托一次**
- **进页自动拉取**（惰性）+ 手动按钮（已确认）
- 三段各自空态可达；桌面 + 移动双端（断点只写 min-width）
- 样式独立 `src/styles/pages-factory.css`，**不改**任何既有样式文件

---

## 9. 全流程模拟（验收脚本）

| 步 | 动作 | 断言 |
|---|---|---|
| 1 | 买家账号在定期购建任务（每隔 1 天 + 到价条件） | 任务建立；条件未满足不下单 |
| 2 | 推进计划时钟到条件达标 | **恰好**生成订单（自动档）/ 待确认单（待确认档） |
| 3 | 切生产经理 → 生产端加载 | 订单行流入阶段 3 后**立即整合**为阶段 2；**幂等**：再加载不重复 |
| 4 | 检查阶段 2 | 按订单任务处于 `pooled`（静息态，不自动聚合到阶段 1）；概览 `pooledTasks > 0` |
| 5 | 点「生成生产任务」 | 阶段 1 出现批次；同商品**多单合并**；`qty` = 来源之和；`sources` 完整 |
| 6 | 再点一次「生成」 | **不产生重复批次**（幂等） |
| 7 | 开工 → 录入良品/不良品 → 完工 | 状态流转合法；`goodQty + defectQty === qty` 校验生效 |
| 8 | 查商品库存 | **库存增加量 = 良品数** |
| 9 | 回定期购 | 「库存 / 到货」条件因库存变化而改变判定（**闭环证据**） |
| 10 | 非法流转用例 | `queued→done`、`done→*`、非生产经理访问 → 全部被拒绝 |

---

## 10. 边界（不在本次范围）

- 不做常驻调度（用户已明确）
- 不做真实 MES / ERP 对接；仍是演示环境的本地数据流
- 不改 `双休购/`、`工程/`（基线原样保留）
- 不做多工厂 / 多产线 / 工序分解（用户选了「三段流转 + 交货期 + 良品数」这一档）
- APK 本轮不做（用户明确「先不打包」）

---

## 11. 已确认决策（原草案的待定点）

| # | 待定点 | **确认结果** |
|---|---|---|
| 1 | 生产端数据范围 | **全局**：读所有账号的订单（工厂接单视角） |
| 2 | 生产经理角色获取 | **两者都要**：新增演示账号 `13700137000 / Sxg12345` **+** 个人中心一键切换 |
| 3 | 订单行流入触发 | **进页自动拉取 + 手动「接收新订单」按钮** |

---

## 12. 实现偏差记录

> 记录「文档怎么写 / 一度怎么实现 / 后来为什么改」的差异，避免同类问题反复。
> 时间按本机（UTC+8）。

### 2026-10-11 · 修复 3 → 2 的整合时机（需求不符，最高优先）

- **原写法**：`production-api.js` 把阶段 3 → 2 的整合放在 `generateTasks()` 内部（约 `:241-258`），
  `ingestOrders()` 只写阶段 3 订单行（`status: 'streamed'`）。
- **改法**：整合移到 `ingestOrders()`，接收订单行后**立即**整合为 `pooled` 按订单任务并把订单行置 `grouped`；
  `generateTasks()` 收敛为**只做 2 → 1**，不再负责任何整合（其返回值 `createdTasks` 恒为 0）。
- **原因**：用户口径是「平台处理，流式接收 3，然后到公司端，整合成 2，即无人工作时，订单停留在 2 阶段，
  有人点击生成生产任务时，输出为 1」。原实现下**不点生成时阶段 2 是空的** —— `pooledTasks` 恒为 0，
  文档 §4.2 所说的「静息态」在存储与概览里都观察不到，等于把公司的整合能力绑死在人的一次点击上。
- **影响面**：`src/js/api/production-api.js`（`ingestOrders` / `generateTasks`）、
  `src/js/pages/factory.js`（导语、两处提示与空态文案）、本文档 §2 / §9 / §7。
- **连带修复（同一轮）**：
  - **A 幂等窗口**：去重集合原先取自已按 `MAX_LINES = 500` 截断的行表 → 544 行数据下第二轮起每轮 `added = 44`，永不收敛。
    改为独立索引 `sxg:factory:ingested`（上限 `MAX_INGESTED = 20000`）。修订后第二轮起 `added = 0`。
  - **B id 复用**：`lineId` 序号原取 `lines.length + 1`，行表截断后计数回退 → 三轮后 500 行里出现 88 条重复 `lineId`。
    改为 `sxg:factory:sequence` 持久化单调计数器（line / task / batch 共用一个对象）。修订后重复 `lineId` 为 0。
  - **C 原子性**：`generateTasks()` 原先先置订单行 `grouped`、写任务表，之后才因批次校验失败返回 `INVALID_BATCH`
    → 行已改、残留 `pooled` 任务、批次为 0。改为**先构造并全量校验所有批次，全部通过后再一次性落库**；
    任一校验失败则不改任何存储（含日志与计数器）。原文「批次校验失败 → 只拒批次、不回滚前置写入」作废。
  - **D 跨账号同日订单号碰撞**：`orderId` 按账号按日编号，同日两个账号都会得到 `SO202610110001`，
    而生产端「来源订单」只显示 `orderId`，客服回溯会指错单。**订单号生成逻辑不改**（用户选定的低风险方案），
    改为在展示层补**下单人标签**（`昵称 + 掩码手机号`，见 §7）：`sources` 增加 `sourceUserId`，
    `getOverview()` 按 `userId` 现查现拼 `userName`，**手机号不落库**。原文「来源溯源只靠 `orderId` 区分」作废。

### 2026-10-11 · 验收反馈四项：计划时钟条 / 完工弹层消歧 / 分批报工 / 进度可见

- **原写法**：① 生产端没有任何时钟入口，只能切到买家端推进计划时钟；② 完工弹层只写「计划数量 N 件」，
  没有单位与规格说明（用户把「200g×12 盒」的 12 填进了良品数，提交后才被校验打回）；
  ③ 批次只有「一次填满」的完工路径，产出不足时无处暂存；④ 批次卡看不到报工进度。
- **改法**：
  - **① 时钟条**：页面顶部新增 `.factory-clock`（`第 N 天 · 日期` + 推进一天/一周/一月 + 重置时钟）。
    **时钟键 `sxg:clock` 仍然只由 `plan-api.js` 写**（调 `advanceClock` / `resetClock`），
    推进本身会顺带跑一次定期购检查，随后生产端再 `ingestOrders()` 拉新订单并刷新概览；`getOverview()` 只把时钟读出来展示。
  - **② 消歧**：新增 `completionPlanText()` 产出 `计划数量 1 件（规格：12 盒/件，合计 12 盒）`；
    输入框标签带单位；新增 `completionDiff()` 做**实时**差额提示（还差 N / 超出 N / 已报满无需再追加），
    差额不为 0 时确认按钮直接置灰 —— 不再等提交后才报错。
  - **③ 分批报工**：批次新增 `reports[]` 流水（§4.5），新增 `reportBatch()` / `undoBatchReport()`。
    **入库时机按用户原话「一起提交」裁定：报工只存草稿、不入库；最终结批时把累计良品一次性入库**，
    所以取消批次无需回滚库存。单次报工禁止超报（≤ `remaining`）。
  - **④ 进度可见**：`running` 且有流水时卡片显示 `已报 9/10 · 还差 1 件` + 进度条；
    `remaining > 0` 时按钮是「报工」，`remaining === 0` 时变「确认完工入库」；有流水且未结批时提供「撤销上次报工」。
- **向后兼容（硬约束）**：`completeBatch(batchId, { goodQty, defectQty })` 的**一次性完工路径行为一字未改**
  —— 无报工流水时入参就是全量，仍要求 `goodQty + defectQty === qty` 才完工入库
  （`tools/production-check.mjs` 的 40 项断言全部保持通过）。
  有流水时入参语义变为「本次还要追加的件数」，文档 §7 已写明；实现上等价关系仍是
  「累计 + 本次 === qty」，因为上一步已保证 `remaining = qty − 累计`。
- **原因**：用户在 exe 验收时提出的四项反馈；其中 ①② 是明确的口径不符与踩坑，③ 是新需求，④ 是可见性要求。
- **影响面**：`src/js/core/production.js`（`reports` 模型 + 报工/差额纯函数）、
  `src/js/api/production-api.js`（`reportBatch` / `undoBatchReport` / 概览补时钟与进度 / 完工累计入库）、
  `src/js/pages/factory.js`（时钟条、报工与撤销、进度、弹层）、`src/styles/pages-factory.css`、本文档 §4.3 / §4.5 / §7 / §8。
- **未改动**：`plan-api.js`（只调用）、`index.html`、其它页面族样式、`tools/**`。

### 2026-10-11 · 修 `DESIGN-GAP-07`：时钟改按账号 + 生产端「推进全部账号」

- **原写法（缺口根因）**：时钟是**全局单键** `sxg:clock`（所有账号共用一个模拟日期），
  而 `runCheck` 只读**当前登录账号**的 `sxg:plans:<userId>`。
  于是以生产经理身份点「推进一月」：时间动了，但检查的是他自己（0 个任务）→ **一笔订单都不产生**；
  更糟的是内嵌在目录里的种子订单会把 500 行窗口顶满，肉眼看着像「时钟推进了却没反应」。
- **用户裁定（两项）**：① 时间**按账号各存一份**，不要全局单例 → `sxg:clock:<userId>`；
  ② 生产端时钟条**推进全部账号的时间**（生产端本就是读所有账号订单的全局视角）。
- **改法**：
  - `constants.js` 新增 `storageKey.clock(userId)`；`STORAGE_KEYS.clock` 降级为**只读回退初值**
    （`readClock` 按「按账号键 → 旧全局键 → 今天 00:00」取值，`writeClock` 只写按账号键，旧键不删不写）。
  - `plan-api.js` 把 `runCheck` 拆成**参数化的 `runCheckFor(userId, options)`** + 对外鉴权壳 `runCheck`；
    新增 `advanceAllClocks(days)`（枚举有任务的账号 → 逐账号推进 + 跑该账号检查）与 `resetAllClocks()`，
    返回 `{ days, accounts, ordersCreated, pendingCreated, perAccount, reason }`。
  - `mock-api.js` 的 `createOrderFromPlan` 新增可选 `params.ownerUserId`（记到指定账号名下，
    **不切换会话**）；`runCheckFor` 用它替别的账号下单。**该函数里读订单/算当日序号也必须用归属账号**，
    否则会把会话账号的订单叠进归属账号的数组（本轮实际踩到过，已加注释钉住）。
  - 生产端时钟条改调 `advanceAllClocks` / `resetAllClocks`；日期显示支持多账号不一致（`第 0–3 天（各账号不同）`）；
    toast 如实汇报覆盖账号数与订单数，`0` 笔时说明原因；刷新用 `load({ quiet: true })` 防止汇报被覆盖。
- **原因**：用户在 exe 验收后发现「推进时钟不产单」；测试专员把根因定位到 `plan-api.js` 的
  `runCheck` 只读当前账号 + 时钟全局单例，并独立复现（登记为 `DESIGN-GAP-07`）。
- **影响面**：`src/js/core/constants.js`、`src/js/api/plan-api.js`、`src/js/api/production-api.js`、
  `src/js/pages/factory.js`、`src/js/core/production.js`（文案边界）、`src/styles/pages-factory.css`、
  `src/js/api/mock-api.js`（订单归属可选参数）、本文档 §7 / §8 与 docs/09 §2.2 / §7 D10。
- **买家端行为未变**：`advanceClock` / `resetClock` 仍只作用于当前登录账号，`plans.js` 的显示与交互原样。
- **已知待同步（归测试专员）**：`tools/plan-check.mjs` 与 `tools/production-check.mjs` 里仍按
  全局单键 `sxg:clock` 断言（本任务未改 `tools/**`），红断言清单见本轮回执；`TEXT-LIMIT-01`
  因 `production-check` 已把当前口径冻结成断言，**按用户原始指令先不改**，冲突已上报 Lead。

