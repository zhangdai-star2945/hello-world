# 23 · 生产排产预测能力评估（现状 / 缺口 / 波动性风险 / 设计方案）

- 评估对象：`产品\定期购\工程` 当前代码（截至 2026-12-11）
- 用户目标（原文）："通过平台的规划和运筹，将随机产生的单子汇总拆分为企业可以用于预测下一个批次生产量的数据，以指导平台上各个企业按定期订单和历史订单设计下一个批次的生产计划"
- 结论：**当前系统不能提供预测性指导**，只做到了"当下缺口的镜像计算"

---

## 一、结论：现在能算的是"缺口"，不是"预测"

| | 现在有什么 | 用户要什么 |
|---|---|---|
| 计算式 | `R = max(0, D + S − A)`（`core/linkage.js`） | `下一期需求 ≈ ?` |
| `D` 的含义 | **已经出现但还没排产的 pooled 任务量**（`production-api.js:384` 注释："需求 D：pooled（待确认）且未过期"） | **未来会来多少** |
| 性质 | **镜像**：把"已存在的未排产需求"数出来 | **预测**：从历史 + 计划推断未来 |
| 能回答的问题 | "现在差多少要补" | "下一批该生产多少" |

**一句话**：现在的补货建议是**看后视镜**，用户要的是**看前方**。两者不是同一个东西。

---

## 二、缺什么（四层全缺）

### 第 1 层 · 数据：**没有时间序列，连"周期"这个维度都没有落库**

- 订单只有 `createdAt` 时间戳，**从未按周期聚合**过。全仓 grep `forecast|predict|volatility|stddev|dayKey|weekKey|byDay|byWeek` 无任何预测/分桶聚合代码（唯一命中的 `dayKeyOf` 是短信限流用的）。
- 定期购计划有周期（`freqDays`），但**没有把计划展开成未来的需求曲线**——即"未来 4 周这个计划会各自产生多少需求"是算不出来的。
- **缺**：`demandHistory[productId][periodId] = { actualQty, orderCount, stockoutDays }`
- **缺**：`planForecast[productId][periodId] = Σ(计划在该期的预期量 × 历史达标率)`

> 注：`mock-api.js:1072` 已有 `windowRange(windowKey, now)` + 事件区间过滤的**原语**（用于搜索/成交事件统计），可以直接复用来做需求分桶。这是唯一的现成地基。

### 第 2 层 · 指标：**没有任何波动性度量**

- 没有波动率、峰谷比、环比/同比、缺货率、预测偏差（MAPE）。
- 后果：
  - **无法证明"需求变稳定了"**（战略目标无法验收）；
  - **无法判断某商品该拉长还是缩短释放窗口**（这正是 CR-06/CR-07 里要靠算法定的参数）。

### 第 3 层 · 模型：**没有预测，也没有把预测转成生产建议的映射**

- 没有"下一批次生产量"的估计。方案 A 的安全库存是**固定派生**（种子库存 × 0.3），不是由需求波动算出来的。
- 没有把预测需求换算成生产量的链路：需要 `良品率`、`在制量 WIP`、`最小批量`、`产能上限` 四个约束，现在只有 WIP。
- 没有置信区间，企业无法知道"这个数字有多可信"。

### 第 4 层 · 闭环：**没有预测 vs 实际的回校**

- 预测发出去之后，没有记录"预测值"与"后来实际值"的对照，模型无法迭代。

---

## 三、当前系统的波动性风险（实测/代码可证，5 条）

| # | 风险 | 证据 | 后果 |
|---|---|---|---|
| **V1** | **`D` 里过期任务直接蒸发** | `production-api.js:384`：`D` 只算 `dueAt >= now` 的 pooled；过期只统计条数、不计入需求 | 需求会在到期日**断崖式消失**。生产经理若依赖该数字排产，会看到**假下跌信号** |
| **V2** | **预定单不进需求统计** | `D` 只取 pooled 任务；`sxg:preorders` 的 `queued` 单不参与 | **系统性低估**真实需求（已排队但未成交的量被忽略） |
| **V3** | **市场价格乘性抖动，打乱计划节拍** | `market.js`：`stock = clamp(round(baseStock×(0.35+1.3×rand)), 1, baseStock×2)`，另有 12% 概率判缺货 | 定期购的**条件命中时点本身是随机的** → 周期性计划被抖成非周期订单 |
| **V4** | **缺货期的需求完全不留痕** | 批次售罄 → `sold-out`，此期间的浏览/加购/未成交无记录 | **幸存者偏差**：预测模型只看到"买到的"，看不到"没买到的"，长期低估 |
| **V5** | **C 端需求尚未被平滑** | 周合并与拼团（CR-06/CR-07）**尚未实现**；C 端目前仍是即时下单 | 最原始的随机源仍在，任何预测的地基都不稳 |

> 补充：`AUDIT-STATS-01`（8 个统计字段算了但界面没消费）说明**已有部分口径的中间量**，但都是"当下快照"，不是"时间序列"。

---

## 四、要补的设计（预测模块 v1）

### 4.1 输入（每商品 × 每周期）
```js
{
  history:      actualQty[], orderCount[], stockoutDays[],      // 历史（按 periodUnit 分桶）
  planExpanded: [{ periodId, expectedQty, confidence }],          // 定期购计划展开到未来各期
  preorders:    [{ periodId, qty }],                              // 已排队预定
  supply:       { onHand, wip, minBatch, capacityCap, yieldRate }, // 供给约束
}
```

### 4.2 算法（先简单后复杂，**必须可解释**）
1. **基线**：近 4 期加权移动平均（0.4 / 0.3 / 0.2 / 0.1）
2. **季节修正**：按周期类型（周/月/季）算季节指数
3. **计划叠加**：`forecastBase = base × seasonFactor + Σ planExpanded.expectedQty`
4. **缺货修正**：`forecast = forecastBase × (1 + stockoutDays / periodDays)`（弥补 V4 的低估）
5. **置信区间**：用历史残差标准差给 `±1σ`
6. **转生产建议**：
   ```
   建议生产量 = ceil( (forecast + 安全库存 − onHand − wip) / yieldRate )
   再按 minBatch 向上取整，并按 capacityCap 截断（截断要显式告警）
   ```

### 4.3 输出（给企业看的）
```js
{
  productId, periodId,
  forecastQty, forecastRange: [lo, hi], confidence: 'low|mid|high',
  suggestProductionQty,            // 下一批次建议生产量
  basis: ['历史加权', '季节指数 1.23', '计划 +40 件', '缺货修正 +8%'],
  volatility: { cv, peakToAvg, stockoutRate }   // 用来验收"变稳了"
}
```

### 4.4 硬性要求
- **可解释**：必须输出 `basis` 数组，企业要能看懂"这个数字怎么来的"。
- **冷启动**：历史 < 2 期时，退化为"计划量 + 安全库存"，并标 `confidence: 'low'`。
- **有对照**：每次预测落库，事后回写实际值，算 MAPE，持续校准（补第 4 层缺口）。
- **不得静默截断**：建议量被产能上限截断时必须显式提示"产能不足，缺口 X 件"。

---

## 五、落地优先级建议

| 阶段 | 内容 | 依赖 |
|---|---|---|
| **P0** | 把"周期"落成数据维度（`demandHistory` 分桶 + `periodUnit`） | 无（最高优先，其余全靠它） |
| **P1** | 波动性指标（波动率/峰谷比/缺货率/缺货天数） | P0 |
| **P2** | 计划展开（定期购 → 未来各期需求量） | P0 |
| **P3** | 预测 v1（加权移动平均 + 季节 + 计划 + 缺货修正） | P1、P2 |
| **P4** | 转生产建议（良品率/最小批量/产能上限） | P3 |
| **P5** | 预测回校（MAPE） | P4 |

**P0 是地基**，且同时能修 V1（过期需求断崖）与 V4（缺货不留痕）——因为两者都需要"按周期记录需求与缺货"。

---

## 七、P0 实现记录（周期维度地基）

落库时间：2026-12-11。**只做记录与聚合，不改变任何业务流程**（下单 / 排产 / 配额 / 定价 / 锁单全部不动）。

### 7.1 周期定义（`src/js/core/period.js`）

| 函数 | 说明 |
|---|---|
| `periodKeyOf(ts, unit)` | `'2026-W50'`（周）/ `'2026-12'`（月）/ `'2026-Q4'`（季）/ `'2026-H2'`（半年）/ `'2026'`（年） |
| `weekStartOf(ts)` | 该周**周一 00:00（UTC+8）**的毫秒；周以周一为界 |
| `isoWeekKeyOf(ts)` | ISO 周号（由该周**周四**决定归属年，跨年周不错位） |
| `weekKeyToStart(key)` | 周键 → 周一 00:00（与 `isoWeekKeyOf` 互逆） |
| `rollup(weeklyBuckets, unit)` | 周桶上卷成月 / 季 / 半年 / 年 |

**落库粒度为什么只存「周」**：月 / 季 / 半年 / 年都能由周桶随时上卷得到，
反过来「只存月」就再也拆不回周 —— **上卷随时可做，细粒度丢了补不回来**。
上卷归属规则：一周归到**该周周一**所在的月 / 季 / 半年 / 年（跨月周不切分，P0 取最简口径）。

### 7.2 数据结构（`sxg:demand:history`）

```js
demandHistory[productId]['2026-W50'] = {
  actualQty,     // 实际成交件数
  orderCount,    // 成交订单行数
  preorderQty,   // 该期新增预定件数（修 V2：售罄期需求被低估）
  expiredQty,    // 该期过期失效的 pooled 任务量（修 V1：需求凭空蒸发的断崖）
  stockoutMs,    // 该期售罄总时长（修 V4：幸存者偏差）
}
```

辅助键：
- `sxg:demand:stockout` `{ [batchId]: 售罄起点毫秒 }`（结算后删除）
- `sxg:demand:listing` `{ [batchId]: 'on-sale' | 'sold-out' }`（上次观测到的状态，用于识别状态迁移）
- `sxg:demand:expired` `[taskId…]`（已计入 `expiredQty` 的任务，防重复累加，最多保留 2000 条）

**容量**：仅保留最近 **26 周**滚动窗口（`demand.prune()`），单商品历史实测约 **2.3KB**（26 周）。

### 7.3 写入点（全部旁路）

| 事件 | 位置 | 写入 |
|---|---|---|
| 下单成功 | `src/js/api/mock-api.js`（`createOrder` 的 `return ok({order…})` 之前） | `recordOrderDemand(order.items)` → `actualQty += qty`、`orderCount += 1`（按行） |
| 下单后 | 同上 | `syncStockout({ at })` → 结算售罄区间 |
| 创建预定 | `src/js/api/mock-api.js`（`createPreorder` 落库后） | `recordPreorderDemand(productId, qty)` → `preorderQty += qty` |
| **pooled 任务过期** | `src/js/api/production-api.js`（库存联动统计的 `return { items, totals, at: now }` 之前） | `recordExpiredPooled(expiredTaskList, now)` → `expiredQty += qty`（同一 taskId 只记一次） |
| 批次完工入库 | `src/js/api/production-api.js`（`completeBatch` 写回批次后） | `syncStockout({ at })` |

**旁路保证**：`demand-api.js` 的每个导出函数内部 `try/catch` 全包，失败只 `console.warn`；
调用方**不检查返回值**。探针里专门构造「写 `sxg:demand:*` 抛异常」的场景，验证下单仍然成功。

**售罄时长怎么算**：不依赖某个特定调用点 —— 每次 `syncStockout()` 都把「当前批次上架状态」
与「上次观测到的状态」比对：`on-sale → sold-out` 记起点，`sold-out → 恢复` 结算 `now - 起点`，
归到**售罄开始那一周**。因此下单、创建预定、完工入库、读取需求历史时都会顺手补上区间。

### 7.4 读取接口（`src/js/api/demand-api.js`）

- `getDemandHistory({ productId, unit, periods, from, to })` → 上卷后的序列（含空周补零）
- `getVolatility({ productId, unit, periods })` → `{ ok, data }`，`data` 为：
  - `available: true` 时给 `cv`（标准差/均值）、`peakToAvg`（峰值/均值）、`stockoutRate`（售罄时长占比）、
    `expiredRatio`（过期量/总需求）、`mean`、`stddev`、`totalActual`、`totalDemand`、`stockoutMs`
  - **`available: false` + `reason`**：周期数少于 3、窗口内无任何需求、或成交均值为 0 时
    —— **绝不返回 `cv: 0` 冒充「没有波动」**

### 7.5 与设计的偏差 / 口径说明

1. **取消预定 / 取消订单不回滚历史**：历史是「当时确实发生过」的事实记录，回滚会让波动率失真。
2. **售罄时段不跨周切分**：整段归到售罄开始那一周（P0 取最简口径；若将来需要精确到周，可在 `syncStockout` 里按周边界拆分）。
3. **`expiredQty` 依赖库存联动统计被调用**：过期判定本来就发生在那里（`production-api` 的 `D` 计算），
   P0 只是把「被判为过期」的任务旁路记录下来，没有新增定时任务。
4. **`stockoutMs` 的观测精度**受 `syncStockout()` 调用频率影响（下单/预定/完工/读历史时各同步一次），
   不是秒级精确；对「缺口率」这类指标足够，对逐分钟分析不够。
5. **种子数据不回溯**：P0 从启用时刻开始记录，历史周次不会凭空补出订单数据
   （避免制造「看起来有、其实编的」时间序列）。

---

## 八、P2 实现记录（计划展开 + 履约率）

落库时间：2026-12-11。**纯计算层：只读现有数据，不改任何业务行为**（未动 `plan-engine.js` / `plan-api.js` 的下单与检查、订单/批次/配额/定价路径）。

### 8.1 函数落位

| 能力 | 位置 |
|---|---|
| 触发点枚举 `occurrenceInstants()` / `occurrencesInSpan()` | `src/js/core/forecast.js` |
| 命中率 `hitRateOf()`（含冷启动） / 执行记录统计 `countOutcomes()` | 同上 |
| 计划展开 `expandPlan()` / 多计划合并 `mergeExpansions()` | 同上 |
| 履约率 `computeFulfillment()`（样本不足 → `available:false`） | 同上 |
| 未来需求合成 `buildForecastSeries()` / 历史上卷 `rollupHistoryRows()` | 同上 |
| 只读接口 `getPlanExpansion()` / `getFulfillmentRate()` / `getForecastInput()` | `src/js/api/demand-api.js`（P2 区块） |

**时间口径**：`expandPlan(plan, { now, toTs })` 的 `now` 由调用方传入；
`demand-api` 取 **`clockNow(sxg:clock:<userId>)`** —— 定期购是模拟时钟驱动，用墙钟会把未来周期整体算错。
`forecast.js` 内**不出现 `Date.now()`**（纯函数可测）。

**间隔型的网格**：以 `plan.nextRunAt` 为锚点做等差推进（`everyDays`），
锚点缺失/已过期时退回 `lastRunAt` / `createdAt`。这样避免「`lastRunAt` 与 `nextRunAt` 不在同一网格上」时多算一次。
`weekly` / `monthly` 仍用 `core/plan.js` 的 `computeNextRun()` 迭代（只读复用，不改判定逻辑）。

### 8.2 命中率数据来源（可解释）

| 项 | 口径 |
|---|---|
| 数据源 | `sxg:plan-logs:<userId>`（plan-api 的 `appendLogs` 写入的执行记录） |
| 「应触发」`attempts` | `outcome ∈ {auto-ordered, pending, preordered, skipped}` 的记录条数 |
| 「命中」`hits` | `outcome ∈ {auto-ordered, pending, preordered}` —— 条件满足即命中（含转待确认、转预定） |
| `hitRate` | `hits / attempts` |
| `confidence` | `attempts ≥ 4` → `high`；`1–3` → `mid`；`0` → `low` |
| 冷启动 | `attempts = 0` 时 `hitRate = 0.5`、`confidence='low'`、`defaulted=true`，并带 `defaults:{hitRate, reason}` |
| `expectedQty` | `rawQty × hitRate`（条件型计划必须折减，否则系统性高估） |

**为什么不回滚历史**：`saved / paused / resumed / once-done` 这类非触发记录不计入；取消订单/预定也不减历史（与 P0 口径一致）。

### 8.3 去重口径（`totalQty = history + plan + preorder`）

1. `planQty` **只来自未来触发点**：`expandPlan` 从 `now + 1` 起展开，
   已发生的触发早已写进 `historyQty`（P0 的 `actualQty`），因此不会重复计；
2. `preorderQty` 只算 `status === 'queued'` 的预定（`fulfilled` 已生成订单 → 进 history；`canceled` 不再占需求），
   按 `createdAt` 归属周期；
3. 预订单按 `sxg:preorders:` 前缀**独立扫描**（没有定期购计划的账号也可能有预定）。

### 8.4 与设计的偏差 / 口径说明

1. **`expandPlan` 的签名**：设计写 `expandPlan(plan, { fromTs, toTs, unit })`，实现用 `{ now, toTs, unit }`
   —— `fromTs` 恒等于「账号模拟时钟的现在」（未来展开的语义起点），显式区分 `now` 可避免调用方误传墙钟。
2. **`hitRateOf(attempts, hits)`** 接收已统计好的样本，而不是自己去读日志：
   纯函数更好测，读库由 `demand-api` 负责（保持 core 层零存储依赖）。
3. **`getFulfillmentRate` 的 `available` 在返回体顶层**（便于 `{ok:true}` 树下直接判断），
   与 P0 的 `getVolatility().data.available` 形状略有差异；两者都遵守「样本不足不返回 0/1」。
4. **`planQty` 取整**：`expectedQty` 是小数（例如 2.5），合成到 `planQty` 时用 `Math.round`（周期需求量按整数件展示）。
5. **`once` 型计划**：只有 `nextRunAt` 落在窗口内才算 1 次（`computeNextRun` 对它返回 `Infinity`）。

---

## 九、P3 实现记录（预测模型 v1）

落库时间：2026-12-11。**纯计算层 + 旁路留痕：不改任何业务路径**（`plan-engine.js` / `plan-api.js` / `mock-api.js` 的业务判定一律未动）。

### 9.1 算法落位

| 环节 | 函数（`src/js/core/forecast.js`） |
|---|---|
| ① 基线（加权移动平均） | `weightedBaseline()` |
| ② 季节指数 | `seasonIndexOf()` |
| ⑤ 缺货修正系数（上限 1.5） | `stockoutFactorOf()` |
| ⑥ 残差 σ | `residualStddev()` |
| 单期预测（合成 ①–⑥ + basis） | `forecastOnce()` |
| 多期滚动预测 | `forecastSeries()` |
| 参数默认值 | `FORECAST_DEFAULTS` / `ALGO_VERSION='v1'` |
| 接口 | `src/js/api/demand-api.js` 的 `forecast()` / `getForecastRecords()`；留痕写入 `writeForecastRecords()` |

### 9.2 参数默认值

| 参数 | 默认 | 说明 |
|---|---|---|
| `window` | 4 | 加权移动平均期数 |
| `weights` | `[0.1,0.2,0.3,0.4]` | **按时间正序（旧→新）**，最后一个给最新一期；不足期数时取末尾几项并归一化 |
| `maxStockoutFactor` | **1.5** | 缺货修正系数上限（90% 缺货也只得 ×1.5） |
| `fallbackRangeRatio` | 0.3 | 样本不足以估 σ 时的经验区间 ±30% |
| `seasonMinPeriods` | 2 | 季节指数至少要 2 个同相位点 |
| `retentionPeriods` | 26 | 留痕保留期数（单商品上限） |

`confidence`：基线用满 4 期且季节可用 → `high`；≥2 期 → `mid`；冷启动 → `low`。

### 9.3 计算链（可解释）

```
baseline   = 加权移动平均（近 4 期）
season     = 同相位均值 / 总均值   （不足则 1.0，basis 标注「季节:数据不足=1.0」）
withPlan   = baseline × season + planQty          （planQty 来自 P2，已含命中率折减）
floored    = max(withPlan, preorderQty)           （预定是**下限**，不是加项）
corrected  = floored × min(1.5, 1 + stockoutDays/periodDays)
forecastQty= round(max(0, corrected))
range      = corrected ± σ（样本不足时 ±30%，basis 标「经验比例」）
```

`basis` 固定输出五项：基线 / 季节 / 计划 / 预定下限 / 缺货修正（值 + 中文说明），企业可以直接看懂数字怎么来的。

### 9.4 留痕（P5 算 MAPE 的前提）

- 键：`sxg:forecast:records`（`STORAGE_KEYS.forecastRecords`）。
- 每条：`{ id, productId, specId, periodId, unit, forecastQty, range, confidence, basis, generatedAt, algoVersion:'v1' }`。
- **旁路**：`writeForecastRecords()` 内部 try/catch 全包，写失败只 `console.warn`，**预测照常返回**（探针专门构造该键抛异常验证）。
- **去重与容量**：同「商品 + 规格 + 周期 + 算法版本」后写覆盖先写；单商品最多保留 **26 个周期**（按 `generatedAt` 倒序）。
- `getForecastRecords({productId, specId, periodId, unit})` 只读查询。

### 9.5 与设计的偏差 / 口径说明

1. **权重顺序**：设计写「权重 0.4/0.3/0.2/0.1」，实现用**时间正序** `[0.1,0.2,0.3,0.4]`（最后一个给最新一期）。
   两种写法等价于同一组数字，但实现选择「下标与历史数组同序」，避免调用方反向传数组时算错（探针按 `0.1×10+0.2×20+0.3×30+0.4×40=30` 断言）。
2. **多期预测是滚动的**：`forecastSeries()` 把上一期的预测值追加进历史再预测下一期，
   避免 4 期全用同一条基线（否则区间与数值完全重复）。
3. **缺货修正口径**：用「基线 × 系数」而不是「(基线+计划) × 系数」—— 计划量本身是未来需求，
   不应再被历史缺货率放大；实现上 `corrected = max(baseline×season + plan, preorder) × factor`。
4. **季节长度**：周=52、月=12、季=4、半年=2、年=1；年周期 `len=1` 直接返回 1.0 并标「无季节可比」。
5. **冷启动区间**：`range = [forecast, forecast]`（区间不估），并标 `rangeBasis:'冷启动:不估区间'` ——
   不给假的宽区间，避免被误读成「预测可靠」。
6. **本阶段不输出生产建议量**（P4 才做，需要良品率 / 在制 / 最小批量 / 产能上限）。

---

## 十、P4 实现记录（生产参数 + 统计安全库存 + 生产建议量）

落库时间：2026-12-12。**只给建议、绝不自动生成批次**；未改订单 / 批次 / 配额 / 定价 / 计划判定。

### 10.1 生产参数模型（商品级，规格可覆盖）

`src/js/core/production-plan.js`：

| 字段 | 默认 | 说明 |
|---|---|---|
| `yieldRate` | `1.0` | 良品率，必须 ∈ (0, 1] |
| `minBatchQty` | `1` | 最小批量 |
| `capacityCapPerPeriod` | `null` | 周期产能上限（null = 不限） |
| `leadTimeDays` | `null` | 生产提前期（null = 未填） |

- 存放：`sxg:products[].production`；`specs[].production` 可**浅合并覆盖**商品级（`normalizeProductionParams(product, specId)`）。
- 写入入口：`product-admin-api.saveProductionProfile(productId, payload)` → `mock-api.updateProductionParams()`（商品数据的唯一写入口）。
- 校验：`validateProductionParams()` —— 良品率 (0,1]、最小批量 ≥1、产能上限 ≥ 最小批量、提前期 0–365 天。
- 未填：走保守默认并 `defaulted:true`（`fields` 列出落在默认上的字段；`capacityCapPerPeriod/leadTimeDays` 的 null 是合法状态，不计入 defaulted）。

### 10.2 安全库存升级为统计口径

`production-plan.js` 的 `safetyStockOf({ sigma, serviceLevel, seedStock })`：

```
σ 可用（且 > 0）：安全库存 = round(z × σ)      z：90%→1.28 / 95%→1.65 / 99%→2.33（默认 90%）
σ 不可用：        安全库存 = max(10, round(种子库存 × 0.3))   ← 原口径
```

两种口径都返回 `basis` 文案（「按需求波动 z×σ（z=1.28，σ=10.00）」/「σ不可用，退回固定派生（种子库存 300 × 0.3，下限 10）」），
`core/linkage.js` 的 `safetyLineInfo()` 把它透给方案 A 卡片；`safetyLineOf(product, seedStock, options)` 保持原签名，
**不传 σ 时行为与改动前完全一致**（探针有兼容断言）。

### 10.3 生产建议量（核心纯函数）

`production-plan.js` 的 `suggestProduction()`：

```
① 良品率校验 (0,1]              → 越界返回 error，不除零
② rawNeed          = 预测 + 安全库存 − 在库 − 在制
③ adjustedForYield = rawNeed / yieldRate（保留两位）
④ roundedToBatch   = ceil(adjusted / minBatch) × minBatch   ← 一律向上（宁多勿少）
⑤ suggestedQty     = min(roundedToBatch, capacityCap)
   truncated / shortfall 必须显式返回（缺口 = roundedToBatch − capacityCap）
```

`rawNeed ≤ 0` → `suggestedQty = 0`，`reason` 说明「库存+在制已覆盖预测」。
`reason` 数组按步骤给「毛需求 / 良品率还原 / 最小批量取整 / 产能截断」四条中文说明。

**手算样例**（探针逐步断言）：
`predicted 100 / safety 40 / onHand 30 / wip 10 / yield 0.95 / minBatch 50`
→ rawNeed `100` → adjusted `105.26` → rounded `150` → suggested `150`；
cap=100 时 → suggested `100`、truncated `true`、shortfall `50`。

### 10.4 接口与页面

| 项 | 位置 |
|---|---|
| 生产建议接口 | `demand-api.getProductionSuggestions({productId?, unit?, serviceLevel?})` |
| B 端录入 | `#/products-admin` → 商品资料区「生产参数」分组（良品率 % / 最小批量 / 产能上限 / 提前期）+ 「保存生产参数」 |
| 生产端展示 | `#/factory` 新增「⑤ 生产建议量（预测 → 建议）」区块：`建议生产 N 件` + 完整算式 + `安全库存依据` + 置信度/冷启动徽标 + 产能缺口警示 |
| 样式 | `pages-admin.css`（`.admin-production*`）、`pages-factory.css`（`.factory-plan*`） |

页面上的建议**只是数字**：没有任何「一键生成批次」的动作，生产端仍是「静息态 + 人工触发」。

### 10.5 与设计的偏差 / 口径说明

1. **`defaulted` 只统计必填类字段**（`yieldRate` / `minBatchQty`）；
   `capacityCapPerPeriod` / `leadTimeDays` 的 `null` 是合法「不限 / 未填」，不计入缺省字段列表。
2. **安全库存按商品（seedStock）算一次**，同一商品的各规格共享同一个安全库存；
   在库 `onHand` 则按规格分别统计（批次剩余按 `specId` 过滤），避免「A 规格有货就以为 B 规格也有」。
3. **`onHand` 的口径**：有批次时用「在售批次剩余之和」，一条批次都没有时退回 `product.stock`（与 CR-05 的 legacy 口径一致）。
4. **预测取下一期**（`periods=1`）：生产建议针对「下一个周期」，不是整段预测的总和。
5. **产能上限截断不静默**：`truncated/shortfall` 一路透到页面，并显示「⚠ 产能上限 X，缺口 Y 件」。
