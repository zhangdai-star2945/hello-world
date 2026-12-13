# 定期购 · 测试基线（测试专员常驻文档）

> 维护人：`qa-specialist`（软件功能测试专员，常驻角色 —— 本项目此后**所有测试**归我）
> 首版：2026-10-11 12:12（UTC+8）｜本次冻结修订见 §0.2
> 定位：这不是一份「跑过了、全绿」的报告，而是**把过去真实犯过的错固化成可执行断言**的基线。
> 一句话原则（来自记忆账本）：**成功的方法都在制造能被证伪的观测；失败的方法都在无法证伪的假设上继续投入。**

---

## 0. 冻结修订与环境

### 0.1 环境硬约束（别重复踩）

| 事项 | 事实 | 做法 |
|---|---|---|
| `pwsh` 不在 PATH | 我的环境里没有 shell 可用 | 一律用 `run_code`（Node）+ 绝对路径 |
| `node` 也不在 PATH | `where node` 失败 | 用 `C:\Users\HP\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.21.0） |
| **`process.execPath` 不是 node** | 在 run_code 里它是 `DeepSeek Harness.exe` | **首轮我因此拿到过一次"假通过"**（见 §3 A 组）：脚本"exit 0、零输出"其实是根本没跑。判定套件是否真跑，必须看它是否打印条数 |
| 端口 | 5301 上有 Lead 的服务 | **自检脚本每人独占端口**（我用 5402）；`e2e-render.mjs` 已改为 HTTP 探针（bind 探针会把 `0.0.0.0` 上的服务误判成"无服务"） |

### 0.2 本次冻结的修订指纹（sha256 前 16 位）

| 文件 | 指纹 |
|---|---|
| `src/js/api/plan-api.js` | `c3ef8b15015a7650` |
| `src/js/api/mock-api.js` | `751c3640f7b763c3` |
| `src/js/api/product-admin-api.js` | `b1a0b580dba13f8a` |
| `src/js/api/production-api.js` | `22b83c9dbe1d7ae3` |
| `src/js/api/demand-api.js` | `8dbfb4f029c3206c` |
| `src/js/core/domain.js` | `3c4195a6f28ca00c` |
| `src/js/core/period.js` | `ebe7692d6b720fca` |
| `src/js/core/demand.js` | `d172a850f549e009` |
| `src/js/core/constants.js` | `22d0b48a415d7786` |
| `src/js/pages/product-detail.js` | `1b3ca40fa14d44e4` |
| `src/js/main.js` | `25f47d0a44033933` |

> 工具类（`tools/*.mjs`）每轮都会因为"断言跟着语义改"而变化，所以不冻结它们的指纹；判据改为**跑完必须全绿 + 变异测试有牙**。
> **task-17（买家侧第二步）已落地**：上表即本轮（task-18 ②）验证时的完整快照；买家侧 3 个永久 e2e 场景已补（见 §2）。

**稳定窗口**：**task-21/22 轮**：`src/**` 最后写入 2026-12-11 16:17（CR03-BATCH-BYPASS-01 + CR05-DOMAIN-WRITE-01 修复），本轮全量跑于 16:30–16:52，期间零改动。

> 前几轮的指纹（`d4e864ff04db` / `38412f3a` / `2e157463d5f8` / `310d8d19…（旧）`）已随 task-10 / task-12 / task-15 / task-17 落地而**作废** —— 这张表本身就是"指纹一变、结论作废"的执行样本。

**纪律**：任何"已验证"的结论只对这个指纹有效。**指纹一变，结论作废**（`anti-stale-artifact-verified`：构建/修改失败后仍报"校验全绿"，因为校验脚本挑的是上一版产物）。后续每次签字前先算指纹。

### 0.3 数据域地图（谁都该先看这一张）

> 本项目**没有后端**，所有状态都在 `localStorage`；同一类数据可能落在**多个域**里。
> **双域合并读取**是最容易静默丢数据的地方（只读一个键 → 另一半数据凭空消失，且不报错）。

| 域（键） | 存什么 | 谁写 | 读的时候要注意 |
|---|---|---|---|
| `sxg:products` | 商品目录 + CR-05 的 `params` / `standards` | 种子化 / `product-admin-api.saveProductProfile` | 老的 12 个商品仍是回退 7 行（无 `group`） |
| `sxg:factory:batches` | **生产批次**（`lotNo` / `cert` / `listing` / `sellableQty` / `soldQty`） | `production-api`（完工入库派生）、`product-admin-api`（货号/证明/上架/售出） | `listing`/`sellableQty`/`soldQty` 是**派生**字段，读时以 `deriveBatchListing()` 重算为准 |
| **`sxg:sale:batches`** | **演示用种子在售批次**（每个种子商品 1 条） | 种子化（`buildSeedBatches()`） | **必须与 `factory:batches` 合并读取**；单独存在是为了不污染生产端的"批次守恒/批次表为空"不变量 |
| `sxg:preorders:<uid>` | 预订单（`status: queued/fulfilled/canceled` + `planId`） | `mock-api.createPreorder` | 按账号隔离 |
| `sxg:factory:lines / tasks / logs / ingested / sequence` | 阶段 3 订单行 / 阶段 2 任务 / 审计日志 / 去重索引 / 单调计数器 | `production-api` | `lines` 会被 `MAX_LINES=500` 截断，去重索引独立于它 |
| `sxg:clock:<uid>` | **按账号**计划时钟；旧 `sxg:clock` 只作只读回退 | `plan-api`（唯一所有者） | 不要直接写；老键不删不写 |
| `sxg:plans:<uid>` / `plan-pending:<uid>` / `plan-logs:<uid>` | 定期购任务 / 待确认单 / 执行记录 | `plan-api` | 按账号隔离 |
| `sxg:orders:<uid>` / `sxg:cart:<uid>` / `sxg:receiver:<uid>` | 订单 / 购物车 / 收货人 | `mock-api` | 按账号隔离（PII 边界） |
| `sxg:users` / `sxg:session` | 用户表（**全局**，含手机号）/ 会话 | `mock-api` | 全局键不得再散落 PII 副本（见 `PII-FACTORY-01`） |

**合并读取的唯一口径**（`mock-api.js:1754` `readSaleBatches()`）：
```
factory:batches（标记 __source='factory'） ⊕ sale:batches（__source='sale'）
  → 每条先 withBatchListing() 重算派生
  → 商品视图 withSale() 得到 sale.mode / remaining / hasBatches / perSpec / batchId / lotNo / cert
  → 一条批次都没有的商品：退回 product.stock（legacy 兜底）
扣减时 applyBatchAllocations() 按 __source **分别写回两个域**（不能只写一个）
```

**对应的断言（本轮已有 / 待补）**：
- 已有：`cr05-check` 断言「无批次商品退回 legacy」（§② 的 ⑧）；
- **待 task-17 落地后补**：①「同一商品在 `sale:batches` 的在售批次能被商品视图看到」；②「在 `factory:batches` 新建的完工批次同样能被看到」；③「两域各有一条同规格批次时，合并视图的 `perSpec` 不丢其中任何一条，且售出按 FIFO 分别写回原域」——这条正是 Lead 点出的"双域合并最容易漏"的位置。

---

## 1. 我的职责（长期）

1. **回归基线维护**：本文档是基线的唯一出口；新增/升级断言必须先在这里登记「防的是哪条老坑」。
2. **复核过去的错**：长期账本里 69 条 `anti-*`（其中 25 条有独立笔记）逐条判相关性与可断言性，把可断言的落成代码（§3）。
3. **独立复核队友产出**：不接受自述，只接受复现（`sop-verify-subagent-claims`）。
4. **语义变更时代替开发者改断言？不。** 断言升级由原作者的套件所有者做，我只做**交叉验证 + 我在自己范围内的回归补充**（避免"既改实现又改测试"的防作弊失效）。
5. **缺陷只记录 + 给复现命令**，交 Lead 派发；我不改 `src/**`。

---

## 2. 全量基线结果（真实命令 · 真实条数）

跑法（cwd = `C:\shuangxiugou\产品\定期购\工程`；`NODE` 见 §0.1；**e2e 必须用本目录起的服务**，否则会被新鲜度闸门拒绝）：

```text
"<NODE>" tools/validate.mjs
"<NODE>" tools/plan-check.mjs
"<NODE>" tools/production-check.mjs
"<NODE>" tools/factory-flow-sim.mjs
"<NODE>" tools/regression-crosscut.mjs
"<NODE>" tools/regression-privacy.mjs
"<NODE>" tools/cr05-check.mjs
"<NODE>" tools/check-runtime.mjs
"<NODE>" tools/e2e-render.mjs --port <独占端口> --out .qa-cr05-verify/e2e   # 先起：PORT=<端口> "<NODE>" server.mjs
"<NODE>" .qa-cr05-verify/ui-admin.mjs                                  # CR-05 商品管理页冒烟（2 项 + 截图）
"<NODE>" .qa-cr05-verify/mutate.mjs                                    # CR-05 变异测试（4 个变异）
```

| 套件 | 条数 | 退出码 | 耗时 | 备注（日志：本轮 `.qa-cr05-verify/`，上轮 `.qa-clock-verify/`、`.qa-report/`、`.qa-qa/`） |
|---|---|---|---|---|
| `validate.mjs` | **162 / 162** | 0 | 12.6 s | 领域规则；**已解除参数 7 行 / 路由 16 的测试冻结**（见 §4.3） |
| `plan-check.mjs` | **40 / 40** | 0 | 约 9 s | CR-03 + **定期购 × 批次售罄（旗舰路径）**：不下单 / 零写入 / 转 queued 预订单 / `preordered` 计数 / 有货成交对照 |
| `production-check.mjs` | **69 / 69** | 0 | 18.5 s | CR-04 生产端 + task-10 报工 + task-12 按账号时钟 |
| `factory-flow-sim.mjs` | **22 / 22** | 0 | 2.9 s | 「采购—生产—库存」闭环证据链 |
| `cr05-check.mjs` | **35 / 35** | 0 | 约 40 s | CR-05 全量 + 买家侧 + **双域写回污染护栏**（3 轮读管理页，两域逐字节不变、`__key` 0 次） |
| `e2e-render.mjs` | **43 场景 / 43 通过**（连跑 2 次稳定） | 0 | 约 160 s | 真浏览器；**含 4 个 CR-05 B 端永久场景**（desktop / mobile / guard-buyer / publish-flow 真点）；含服务端新鲜度闸门与 boot+骨架屏等待 |
| `check-runtime.mjs` | 交付夹逐文件可达性 | 0 | 0.2 s | 结论：交付夹恰好包含运行所需全部文件 |
| `regression-crosscut.mjs` | **35 / 35** | 0 | 约 14 s | 跨切面 + **P0 新模块**（period / demand / demand-api）：周期键边界 / 26 周裁剪 / 波动性 `available:false` / 旁路性 |
| `regression-privacy.mjs` | **3 / 3** | 0 | 0.4 s | PII 边界；另登记 1 条发现 |
| `verify-task10.mjs` | **17 / 17** | 0 | 3.6 s | task-10 报工全链路 + 兼容路径 |
| `ui-check.mjs` | **13 / 13** | 0 | 约 25 s | task-10 CDP 真点 + 4 张截图 |
| `verify-task12.mjs` | **15 / 15** | 0 | 约 6 s | 时钟隔离 / 老键回退 / 推进全部 / 无越权 |
| `ui-clock.mjs` | **5 / 5** | 0 | 约 20 s | 时钟条显示语义；3 张截图 |
| `ui-admin.mjs`（**本任务新增**） | **2 / 2** | 0 | 约 15 s | 商品管理页：三大分区 + 批次卡 pending-cert + 待办条目 |
| `mutate.mjs`（**本任务新增**） | base 绿 + **4/4 变异全部变红** | 0 | 约 90 s | 两条完工路径 / 证明校验 / 超卖 / 货号唯一 |

合计约 6 分钟。原始输出：`.qa-cr05-verify/*.log`（本任务）、`.qa-clock-verify/*.log`、`.qa-report/*.log`、`.qa-qa/*.log`。

**task-10 实测出来的三条硬事实**（都能复现）：

1. **时钟同源**：生产端顶部时钟条与买家端读的是同一个 `sxg:clock`；`advanceClock/resetClock` 的写入者只有 `plan-api`（静态自查：生产端两文件零写时钟代码）。
2. **推进时钟跑的是「当前登录账号」的检查**：以生产经理身份推进 30 天，**即使买家有任务，也不会产生订单**（实测：买家订单 0 → 0 笔）；给生产经理账号自己建一个必然触发的任务后再推进，立刻产生 11 笔订单 —— 证明是"账号范围"而不是"时钟坏了"。这就是待用户拍板的设计缺口 ⑦。
3. **报工是草稿、结批才入库**：报工若干次期间 `sxg:products` **逐字节不变**（实测用 JSON 全量比对），结批时库存增量 **恰好等于累计良品**（实测 7 件）；超报被 `INVALID_REPORT` 拦住且存储零改动。

浏览器侧真实证据（e2e 摘录 + 本轮截图）：

- `factory-empty-desktop`：`阶段3=0 行 / 阶段2=2 单 · 5 件 / 阶段1=0 批`，`streamed=0`；
- `#/factory` 顶部时钟条：`第 0 天 · 2026-10-11 周日` + 推进一天/一周/一月/重置时钟（截图 `.qa-report/ui/01-clock-bar.png`）；
- 用户那个坑真机复现（商品「希腊风味酸奶 200g×12 盒」/ 规格「12 盒」/ 计划 1 件）：弹层写「计划数量 1 件（规格：12 盒/件，合计 12 盒）」，把 12 填进良品数 → 立刻「超出 11 件（已填 12 / 计划 1）」且「确认完工」置灰（截图 `03-complete-modal-误填12…png`）；
- 报工弹层超报 → 「本次报了 2 件，超过剩余 1 件」+ 确认置灰（截图 `02-report-modal-over…png`）；
- `logout-buyer` / `logout-factory` / `cart-remove-line`：真点后 `hasSession=false` / `linesAfter=0`（防"按钮能点但没反应"复发）。

---

## 3. 历史踩坑清单 → 回归断言映射

来源：`memory/ledger.md`（69 条 `anti-*` + 42 条 `sop-*`）与 `memory/notes/anti-*.md`（25 条独立笔记，逐条读过）、`memory/state.md`、`chat-log/chat-2026*.md`、`mode-6-rnd-2026*.md` 的「迭代记录/缺陷修复」、`docs/09-plan-design.md §7 实现偏差记录`、`docs/10-factory-design.md §12`、`docs/12-记忆一-我犯的错与纠正.md`、`docs/13-记忆二-方法的成败.md`。

### A. 假通过 / 空断言（最危险的一类：不红，却什么都没验）

| ref | 教训（真实发生过） | 现在防它的断言 |
|---|---|---|
| `anti-false-pass` | 自检项只取了变量、没有任何 `if` 判断 → 永远 PASS；检查器自身语义错导致 3 处假阴假阳 | `regression-crosscut.mjs` **A 组元测试**：喂一条恒假断言，确认检查器真的判红；`check()` 缺一不可 |
| `anti-presence-assertion-blind` | 全站 127 套场景从未加载，兜底卡也是几个 rect/circle，"有没有东西"型断言照样满分 | 生产端断言全部改为**判别性取值**：`pooledTasks===订单数`、任务必须 `pooled` 且 `qtyTotal>0`（`production-check` + `crosscut` I 组） |
| `anti-vacuous-assertion` | 夹具没造出前置状态 → 断言恒真，"绿的"什么都没验 | `production-check` 里由我加进 6 条**元断言**（前置行数≥3、任务表真的落库、`createdTasks===订单数`…）；`crosscut` I 组先断言"订单真的写进存储" |
| `anti-lucky-pass-by-side-effect` | 断言一直绿是因为**另一个机制恰好挡住**（重复添加被拒 → 计数停在 1） | `crosscut` I 组：重复接收后同时断言 `added===0` **且**任务表长度不变（两个独立观测） |
| `anti-unverified-audit-tool` | 把体检脚本自己的返回值当成事实（`pickSenseScene()` 实际返回 `{tag,scene}`）→ 报出"德语 100% 兜底"这种全错结论 | `crosscut` H 组：解析不出 `buildStats` 键时**直接判红**（"本用例恒真，先修脚本"），不允许"解析为空→静默通过" |
| `anti-test-own-bug` | 测试脚本用了不存在的函数（`F2`），把框架 bug 当产品缺陷追查 | `crosscut` **B 组**：`src/**/*.js`（57 个）与 `tools/*.mjs`（18 个）逐个 `node --check` —— 脚本自己语法坏掉就整段跑不到；失败先问"红在谁身上" |

### B. 陈旧产物 / 验证了旧东西

| ref | 教训 | 现在防它的断言 |
|---|---|---|
| `anti-stale-artifact-verified` | 构建失败后仍报"校验全绿"——校验脚本挑的是 dist 里**上一次的**旧文件 | `crosscut` **D 组**：交付夹与源**逐文件 SHA256 对拍**；且 **exe mtime 必须晚于所有源文件** |
| `anti-stale-snapshot` | 交付包一天内刷新 4 次仍反复过期；第三方读的是落后一版的设计文档 | 同上；并把**指纹写进文档**（§0.2），改了源就作废旧结论 |
| `anti-verify-mutates-target` | 为了看校验输出手跑构建脚本 → 把被核验的产物改掉了（自己制造了自己要查的不一致） | **本轮我拒绝跑 `make-dist.mjs`/`build-exe.mjs` 做"幂等性验证"**（会重写交付夹）→ 记入 §5 未验证清单 |
| `anti-doc-no-propagation` | 改了事实却不传播，README/指南/dist 旧副本继续误导 | `crosscut` **E 组**：源码与入口不得残留旧品牌「双休购物」（允许历史说明「双休购分支」）；有 exe 就必须在 `使用说明.txt` 里提到 |
| `anti-phantom-citation` | 引用已删除/从未落盘的文件当证据 | 本文件提到的每条产物都必须真实存在（§2 的日志路径已逐个核对） |
| `anti-nonidempotent-build` | 构建脚本无条件写盘 → 每次重跑静默破坏"产物==源"的一致性 | D 组把"产物==源"变成可执行判据；幂等性本身见 §5 |

### C. 静默失效（不报错、不抛异常、只是不对）

| ref | 教训 | 现在防它的断言 |
|---|---|---|
| `anti-wrote-render-never-registered` | 写好 render 却忘了注册 → boot 正常、页面永远停在启动态 | `crosscut` **C 组**：路由表 `name→file` 必须与 `main.js` 动态加载表一致，且文件真实存在 |
| `anti-two-load-paths` | 同一引擎 Node 侧与浏览器侧是两条加载路径，Node 里好看、浏览器里全站降级 | `crosscut` C 组（注册表不变量）+ **e2e 真浏览器**断言页面真的渲染出内容（39 场景） |
| `anti-swallow-catch` | `.catch(() => {})` 吞掉异步渲染错误 → 整块功能静默消失 | `crosscut` **F 组**：`src/**` 扫描吞异常的 catch（4 种写法） |
| `anti-computed-but-unconsumed` | 算出来、显示出来，却没有任何消费者 → 同屏自相矛盾 | `crosscut` **H 组**：页面消费的每个统计字段必须由 `buildStats` 真实产出；反向（算出没人用）作为 `AUDIT-STATS-01` 审计发现 |
| `anti-derived-display-stale` | 派生显示值只在渲染时算一次 → 数据变了界面没变 | e2e 断言的是**取值**（`阶段3=0 行 / 阶段2=2 单`）而不是"元素存在" |
| `anti-dead-guard-by-data` | 闸门代码是对的，但数据够不着（20 张 ≈ 2.3 分钟 vs 10 分钟闸门）→ 死代码 | `production-check` 的超量用例：**把条件逼到 true**（注入 `MAX_BATCH_QTY+1` 的 pooled 任务）验证上限闸门 |
| `anti-dead-parameter` | 参数被解析但从未使用，文档/界面跟着错 | `crosscut` F 组：`server.mjs` 必须真的读 `PORT`/`HOST`，且 README 必须写怎么换端口 |
| `anti-navigate-same-hash` | 同 hash 静默返回 → 数据变了界面不刷新，看着像保存失败 | e2e 的交互场景用 `preScript` **切 hash 后再断言**，且真点按钮后读 DOM（`plans-interaction`、`logout-*`、`cart-remove-line`） |
| `anti-metric-jump-to-100` | 指标突变先怀疑自己刚改坏了匹配逻辑 | `production-check` 里"超出上限"必须 `ok:false` 且 `error.code==='INVALID_BATCH'`、批次表为空（不允许"生成成功但没数据"） |

### D. 测试脚手架自身（会把你带进沟里的那类）

| ref | 教训 | 现在防它的做法 / 断言 |
|---|---|---|
| `anti-fixture-bypasses-api` | 夹具绕过被测系统 API 直接改底层存储 → 绕过了缓存与 flush，测出假象 | 所有夹具走 `mock-api`/`production-api`（`sop-state-through-app-api`）；`crosscut` I 组额外断言"前置状态真的写进存储" |
| **（本轮真实复发）** | `production-check` 的"超出单批上限"用例原本**直接往 `sxg:factory:lines` 塞一条超量行**，修复 E 后 `generateTasks` 不再从行表整合 → 闸门根本走不到，报 `true !== false` | 已由 `prod-check` 改为**注入超量 pooled 任务**（`createTaskFromLines`，走引擎口径）；这正是"夹具绕过 API"的活体样本 |
| `anti-nonhermetic-selftest` | 固定 `--user-data-dir` 让 localStorage 跨轮残留 → 同一份代码时而通过时而失败 | `crosscut` **J 组**：同一进程内连跑两轮场景，**观测快照必须逐字节一致** |
| `anti-multi-run-shared-port` | 多人共用 QA 端口 → 一方收尾杀服务，另一方连锁出**假红且红指向错误目标** | 自检端口独占（我 5402 / e2e 默认 5173）；e2e 探活改成 HTTP 探针 |
| `anti-cross-section-state-leak` | 用例跨小节共享状态 → 把"测错对象"误判成产品缺陷 | 每个数据层用例先 `freshEnv()`/`clearFactoryData()`；`crosscut` J 组把这条变成机制 |
| `anti-destructive-fixture` | 破坏性夹具顺手清掉了本次要验证的状态 | 用例内先断言"前置存在"，再做破坏 |
| `anti-differential-test-drift` | 差分测试的基准版被同步更新 → 退化成"自己跟自己比" | 本轮**不用差分**证明行为不变；改用**变异测试**（§4）：故意改坏实现，看断言是否真的红 |
| `anti-guessing-others-api` | 复核别人产物时凭命名习惯猜导出名 → 探针直接失效 | 复核前先 `grep '^export '`；本轮核对 `createTaskFromLines`/`userLabel`/`maskPhone` 均先读导出表 |
| `anti-shared-file-clobber` | 并发会话共用同一源文件，整篇重写会抹掉对方改动 | **本轮真实复发**：我按 task-8 写 `production-check.mjs` 时，原作者 `prod-check` 也在写（task-7）。处置：我**立即停手**、把已写入的 2 处（`grouped` 断言 + 6 条元断言）逐条交给对方 rebase，并由我**独立复跑核验**（§4）—— 记忆里"改语义后旧断言变成假红"的范例 |
| `anti-misaddressed-delegation` / `anti-read-during-write` | 消息发错收件人 / 一写一读读到中间态 | 流程纪律：写作者唯一化 + 交接后由我复跑（不可自动断言，见 §5） |

### E. 编码与环境

| ref | 教训 | 现在防它的断言 |
|---|---|---|
| `anti-encoding-trap` | `.ps1` 无 BOM → PS 5.1 按 GBK 解析，"脚本照常运行但内部逻辑不执行"；`.bat` LF-only → cmd 秒退零输出 | `crosscut` **G 组**：所有源码合法 UTF-8 且无 U+FFFD；`启动定期购.bat` 必须 CRLF；存在 `.ps1` 必须带 BOM |
| `anti-backtick-in-doublequoted` / `anti-cjk-escape-in-shell` | PowerShell 双引号里的反引号被当转义符静默吃字；内联脚本里 `$` 失效产生 100% 误报的假失败 | 本项目零 PS 依赖；所有检查脚本一律 `.mjs`（Node），不做内联 shell 求值 |
| `anti-implicit-coercion` | 靠 `+=` 拼数组被展平 → 数字/程序名全部错位，且"知道 ≠ 不会再犯"（作者本人一小时内又犯一次） | 断言指向**数值关系**（`批次总量 === 订单行总量 === 独立算出的总量`），用对账而不是"有值" |
| `anti-env-fight` | 明知环境不允许还连试 8 次 | 本环境 3 条硬限制已写进 §0.1，一次判定、改路不再试 |

**未映射（属其他技术域，本项目不适用但保留在账本）**：`anti-aapt2-cjk-path`、`anti-jdoc-wildcard-slash`、`anti-spawn-bat-direct`、`anti-exepath-in-args`、`anti-untranslated-interpolation`、`anti-measurement-artifact`、`anti-single-run-claim`、`anti-uncalibrated-stress`、`anti-blocking-loop`、`anti-sync-wait-for-daemon`、`anti-process-visibility-status`、`anti-degraded-overwrite`、`anti-failure-writes-backup`、`anti-probability-without-cap`、`anti-order-dependent-dedupe`、`anti-copy-instead-of-reference`、`anti-mediating-structure-bloat`、`anti-accuracy-over-coverage` 等（PowerShell/BAT/C#、Android 构建链、UDP 转发、DNS 测量、数据合并类）。判据是**本项目不存在该类代码路径**，不是"不重要"。

---

### G. task-10 新功能（时钟条 / 分批报工 / 弹层消歧）防的是哪几条老坑

| ref | 为什么这条老坑与新功能直接相关 | 落点 |
|---|---|---|
| `anti-presence-assertion-blind` | "有报工按钮 / 有进度条"这种断言抓不出"报工其实没生效" | 断言改为**取值**：`reports[].seq/goodQty/defectQty/note` 逐字段、`remaining` 逐次对账、库存**逐字节**比对 |
| `anti-vacuous-assertion` | 报工用例的前提是"有一条 running 批次"，夹具不真的造出来就全恒真 | 每个报工用例开头断言批次 `status==='running'`、`reports` 条数、`qty>0` |
| `anti-fixture-bypasses-api` | 直接往 `sxg:factory:batches` 塞一条批次最省事，但会绕过 id 计数器与状态机 | 夹具一律 `createOrderFromPlan → ingestOrders → generateTasks → startBatch`，并把"批次数量 === 订单数量"作为前置断言 |
| `anti-derived-display-stale` | 进度条/按钮文案是**派生值**，最容易"数据变了界面没变" | 浏览器侧真点后**轮询等待**并同时校验 DOM 与 `localStorage`（`ui-check.mjs`） |
| `anti-computed-but-unconsumed` | `remaining` 既被页面消费、又被 `completeBatch` 消费，两处口径必须同源 | 页面与接口都取 `reportSummary()`；断言 `reportedGood + reportedDefect + remaining === qty` 恒成立 |
| `anti-test-own-bug` | 点完立刻读 DOM → 读到旧值，把"我读早了"当成产品缺陷（本轮真发生了一次） | `ui-check.mjs` 用 `waitFor` 轮询；探针脚本自身先跑 `base` 沙箱证明保真 |
| `anti-cross-section-state-leak` | 报工用例之间共享同一条批次（本轮真发生了一次：撤销到底之后结批用不到草稿） | 结批用例自己重新报一次，不依赖上一小节的残留状态 |
| `anti-verify-mutates-target` | 变异测试若直接改 `src/**` 就会把被验对象改掉 | 所有变异只在 `.qa-report/mutant/<tag>/` 副本里做，源树全程只读 |

### H. task-12（按账号时钟 / 推进全部账号）防的是哪几条老坑

| ref | 为什么相关 | 落点 |
|---|---|---|
| `anti-stale-artifact-verified` | 改键后"旧断言静默读到 `undefined` 然后变绿"是同一类陷阱的镜像：**绿的可能是没读到东西** | `plan-check` 同时断 API 视角与按账号键，并显式断言"不得再写旧全局键" |
| `anti-vacuous-assertion` | "resetAllClocks 会归零登录者自己"这条一开始**恒真**（登录者本来就是 0） | 变异测试 `N6` 抓到 → 用例补前置（先把登录者推到第 7 天） |
| `anti-verify-mutates-target` | 变异测试若直接改 `src/**`，就把被验对象改掉了 | 6 个变异全部在 `.qa-clock-verify/mutant/` 副本里做 |
| `anti-fabricated-observation` | "这条红是既有问题"是一句**带因果的断言**，必须有改动前证据 | §4.2 用改动前留档报告推翻该说法，并立成回归清单里的一条规则 |
| `anti-presence-assertion-blind` | "时钟条上有数字"抓不出显示的是**谁**的天数 | 断言用页面同款纯函数 `clockLabel()` 断取值（`第 30 天` / `第 30–35 天` / `本账号…`） |
| `anti-backtick-in-doublequoted`（模板字符串版） | 我把反引号写进模板字符串内的注释 → 整个 e2e 脚本 SyntaxError | `regression-crosscut` B 组语法自检当场报红 |

### J. task-21/22：旗舰路径曾零覆盖 + 异步断言恒真

| ref | 教训 | 落点 |
|---|---|---|
| **`anti-flagship-path-uncovered`（本轮新增，最高优先）** | 「主力路径」不等于「被覆盖的路径」：定期购自动下单曾自己走一条**没有批次规则的旁路**，批次售罄照样成交；而 `plan-check` 38 项、`factory-flow-sim` 22 项**全绿** —— 因为它们压根没测过「售罄时跑定期购」。**套件全绿只能证明"已写的东西对"，不能证明"重要的东西被写过"**。 | `plan-check` 新增 2 条（售罄 5 个断言 + 有货对照）；变异 `M9`（跳过 `applyBatchRulesForLines`）必须打红 |
| **`anti-async-check-vacuous`（本轮新增）** | 断言器是**同步**的，喂 async 回调时 Promise 被丢弃 → 打印 ✓ 但什么都没验。我写的两条 async 断言就这么"通过"过一次，是变异 `M13` 把它揭出来的。 | `regression-crosscut` 新增 `checkAsync()`，并让 `check()` **拒绝 async 回调直接判红**（harness 自保护） |
| `anti-unreviewed-module` | 基线扫描时标注"刚创建、未审"的模块会一直盲下去（`period.js` / `demand.js` / `demand-api.js`） | crosscut K 组 **10 条**：周一为界 / 跨年周 / 月季半年年边界 / rollup / 26 周裁剪 / 波动性不返回 0 / seriesOf 补零 / 接口层 / 旁路性 |
| `anti-failure-writes-backup` | 失败路径写库（读路径把合并结果写回、失败时先扣批次） | `cr05-check` 双域护栏（`M10`）+ `plan-check` 售罄零写入（`M9`） |
| **`anti-cross-scenario-state-leak`（本轮新增）** | e2e 场景之间通过 `localStorage` 互相污染：某场景把批次买光后，后续场景的 `createOrderFromPlan` 会**转成预定**（仍返回 `ok:true` 但 0 行订单）→ 生产端渲染成空态，看起来像页面坏了。「加了新场景之后才变红」= 顺序耦合的典型信号。 | `FACTORY_SETUP` 自给自足（清订单 + 归零 `soldQty`）+ 种子自检（`lines<=0` 抛错带诊断 `seedOrders/seedOrderError/saleReset`） |
| **`anti-misleading-green-after-fix`** | 修好「售罄→转预定」后，原本「下单成功」的种子可能只产出 0 行订单，测试只看 `ok` 就会全绿 | 种子自检直接读 `lines`，不看 `ok` |
| **`anti-probe-only-coverage`（本轮新增）** | 「我的清单 / 收货地址 / 发布闲置」三组此前**只有实现方探针（14/14、10/10）**，没有任何浏览器级回归 —— 探针能证明接口对，证明不了**页面真的能点通**。 | 新增 6 个 e2e 场景（含空态引导、默认唯一性、删默认自动补默认、10 档时长 chip、空表单校验文案），并做红→绿验证（5 个变异全部被抓） |


### I. CR-05（批次证明状态机）与「测试冻结设计」这条新反模式

| ref | 教训 | 落点 |
|---|---|---|
| **`anti-test-freezes-design`（本轮新增，最高优先）** | 断言把**实现现状**当成**需求上限**（`params.length === 7`、`ROUTE_TABLE.length === 16`）→ 实现方为了变绿只能把种子数据填成 7 行、并新造第二套路由注册表。**测试应该锁定需求的「下界/回退口径」，不能锁死上限。** | `validate.mjs` 改成「回退为 7 行 / 结构化 ≥9 行」；路由 16 → 17；`cr05-check` 末尾加静态自查防复发；`regression-crosscut` C 组加「只能有一套路由注册」不变量（见 §4.3） |
| `anti-two-load-paths` | 两套加载/注册机制会让同一个页面有两条真相 | 同上：`EXTRA_ROUTES` 被移除，`ROUTE_TABLE` 是唯一注册表（`crosscut` C 组断言） |
| `anti-vacuous-assertion` | "两条完工路径都派生 sellableQty"很容易只测一条 | 一次性完工与分批结批**拆成两条独立用例**，并各自断言 `sellableQty === 良品数`；`M1` 变异只让分批路径红 → 证明两条断言真的分别生效 |
| `anti-presence-assertion-blind` | "证明存进去了"抓不出存的是二进制 | 扫 `localStorage` 全量 JSON：`data:` / `;base64,` / ≥200 字符 base64 段一律判红；并正向断言 `cert` 只有 7 个白名单字段 |
| `anti-fixture-bypasses-api` | 夹具直接改存储会绕过状态机与派生 | 批次、订单、货号、证明全部走应用 API（`createOrderFromPlan → ingestOrders → generateTasks → startBatch → completeBatch → product-admin-api`） |
| `anti-verify-mutates-target` | 变异测试若改 `src/**` 就把被验对象改掉了 | 4 个变异全部在 `.qa-cr05-verify/mutant/` 副本里做，源树只读（`mutate.mjs` 自带 base 沙箱保真检查） |
| `anti-stale-artifact-verified`（**本轮真实踩到**） | 窗口里有服务 ≠ 服务的是这份代码：端口 5173 起的是**旧副本**，e2e 在那上面跑出"39/39 全绿"，结论却对不上当前工程 | 给 `e2e-render.mjs` 加**服务端新鲜度闸门**：把 HTTP 取回的 `constants.js` 与磁盘对拍，不一致直接 exit 2（见 §5.2） |
| **`anti-temp-copy-coverage`（本轮新增）** | 回执里的"42/42、43/43"来自**临时副本**：仓内 `e2e-render.mjs` 只有 39 个场景、`products-admin` 零命中 → 覆盖率是幻觉。与 `anti-stale-artifact-verified` 同族（验证了不存在的产物） | 4 个 products-admin 场景永久落进套件（39 → 43，连跑 2 次全过）+ `cr05-check` 元断言（场景名必须可 grep、总数 ≥43、不重复）；见 §4.4，笔记 `memory/notes/anti-temp-copy-coverage.md` |
| `anti-failure-writes-backup`（同族） | 失败路径仍写库（先扣批次再报错）→ 用户被拒了却真的少了货 | `cr05-check` ④b：结算超卖被拒后，**批次表（两个域）与订单表逐字节不变**；变异 `M6`（失败前先 `applyBatchAllocations`）能把它打红 |
| `anti-vacuous-assertion` | 「双域合并」很容易只读一个域还自我感觉良好 | ⑤ 断言「种子售罄后合并视图必须切到 factory 域批次」，并用 `M5`（只读 sale 域）验证这条断言真的会红 |
| `anti-presence-assertion-blind`（本轮新增实例） | 「有提示文案」不等于「文案对」—— 售罄时页面确实有提示，但错成了「暂无在售批次」 | 单独立 `probe-soldout-copy.mjs` 断言**具体文案**（见 5.1 `CR05-SALEMODE-CONST-01`），不把错误文案冻进 e2e |

---

## 4. 独立交叉验证：`tools/production-check.mjs`（task-7 与 task-10）

原作者 `prod-check` 报「40 项全过、连跑 3 次稳定」。我不采信自述，做了四件事：

1. **独立复跑**（我用 §0.1 的 bundled node）：`exit=0`，**40 项断言全过**，连跑 3 次稳定 —— 与其自述一致。
2. **指纹核对**：`src/js/api/production-api.js` = `d4e864ff04db2e68…` ✅、`tools/production-check.mjs` = `bd351526c6cc0c09…` ✅ —— **与其给出的指纹逐位一致**，说明我验的确实是它验过的那一版（若指纹已变，本结论作废）。
3. **变异测试（注入故障看它是否真红）** —— 全部在**沙箱副本**里做（`.qa-qa/mutant/`），**src 一个字节都没动**：

   | 变异 | 改动 | 结果 |
   |---|---|---|
   | `base` | 未变异的沙箱副本 | exit 0，40/40 —— 证明沙箱保真 |
   | `M1` | 接收时不再置 `grouped`（退回旧语义） | **红 3 项**：`第一次接收`、`静息态`、`生成`前置 |
   | `M2` | 去重索引失效（`seen` 恒空） | **红 12 项**：`重复接收 added=0`、`跨账号只增 B`、幂等等 |
   | `M3` | `lineId` 序号恒为 1（复现"id 复用"） | **红 3 项**：`订单行 id 不得重复`、`窗口顶到上限` |
   | `M4` | `generateTasks` 非原子（校验失败时先落库） | **红 1 项**：`超出单批上限……存储零改动（修复 C）` |

   结论：**这四类断言真的有牙**，不是恒真的摆设。日志：`.qa-qa/mutant-{base,M1,M2,M3,M4}.log`。
4. **它承认写过一条错断言**（"同一张任务可贡献多个批次"）：核对当前代码 —— 已改成"同一批次内 `taskId` 唯一" + "每张 pooled 任务至少进入一个批次"（`referenced.size === pooledBefore.length`），**语义正确**，不再与"多商品订单拆到多个批次"冲突。
5. **我的两处改动**：`grouped` 断言（含"勿回退"注释）与 6 条元断言**均被保留**；我又在其上追加了任务身份守恒（`PT` 格式、一订单一张任务、id 唯一、`qtyTotal` 守恒），语义与设计文档 §4.2 一致。

**一句话结论**：该套件在其冻结修订上**可信**——它不仅能全绿，而且能对四类真实故障模型正确判红；唯一的保留是它仍是**同一人写的实现级断言**，所以结论只对 §0.2 的指纹成立。

### 4.1 task-10（时钟条 + 分批报工）的独立验证与变异测试

我在**新修订**（`38412f3ac96515bd` / `3dd8b523d3052c12` / `3bb48c8ded7f0607`）上重做了同一套动作，全部在 `.qa-report/mutant/` 沙箱副本里做，**`src/**` 一字节未动**：

| 变异 | 注入的故障 | 结果 |
|---|---|---|
| `base` | 未变异的沙箱副本 | exit 0，61/61 —— 沙箱保真 |
| `M1` | 接收时不置 `grouped`（退回 task-7 之前的旧语义） | **红 3 项**（`第一次接收` / `静息态` / `生成`前置）→ 上轮那批断言在新修订上**依然有牙** |
| `M5` | 结批忽略报工草稿（`finalGood = 本次`） | **红 1 项**：`结批：累计良品 + 本次追加 === 计划数量…` |
| `M6` | **报工阶段就写库存**（破坏"报工不入库"时序） | **红 5 项**：报工草稿 / 累加 / 超报 / 撤销 / 结批 全线红 —— 时序断言真的在守时序 |
| `M7` | 撤销时吃掉**第一条**而不是最后一条 | **红 1 项**：`撤销报工：只吃掉最后一次…` |
| `M8` | 去掉超报闸门（`validateReport` 不再拦超报） | **红 4 项**：纯函数 + 数据层超报闸门两处同时红 |
| `M9` | 生产端**直接写** `sxg:clock`（越权写） | **红 1 项**：`静态自查：生产端不得直接写 sxg:clock` |
| `M10` | 概览时钟不再与 `plan-api` 同源（写死 `day=0`） | **红 1 项**：`推进 N 天：两端同时变化…` |

**这就是 task-10 第 4 条要求（"故意破坏一次性完工路径，确认原断言真的会红"）的答案**：`M5` 只红 1 项是**对的**——因为"累计 + 本次 === 计划数量"这条语义只由结批用例守护；而 `M6` 一次红 5 项，说明"报工不落库存"是被**多条独立断言**共同守住的（不是单点）。

日志：`.qa-report/mutant-{base,M1,M5,M6,M7,M8,M9,M10}.log`。

### 4.2 task-12（按账号时钟 / 推进全部账号）的独立验证、变异测试与"预期红"的判定方法

**五条硬要求的独立验证**（`.qa-clock-verify/verify-task12.mjs`，**15/15 通过**，全部是我自建探针、不采信实现方自述）：

| # | 要求 | 实测结论（可复现） |
|---|---|---|
| ① | 账号隔离 | A 推进 5 天 → 只出现 `sxg:clock:u-13800138000`（day=5），B 无键、读到自己的第 0 天；**旧全局键不再出现** |
| ② | 缺口 ⑦ 真修好 | A、B 各有任务 → 以**生产经理**身份 `advanceAllClocks(30)` → 两个账号各推进到第 30 天，**A 产单 11 笔 / B 产单 11 笔**（合计 22） |
| ③ | 无越权 | 推进前后 **session 记录逐字节相同**、`restoreSession().userId` 仍是生产经理；静态扫 `plan-api.js` / `production-api.js` 无 session 写入、无 `loginBy*` |
| ④ | 买家端未变 | `advanceClock`/`resetClock` 只动当前账号，B 不受影响 |
| ⑤ | 向后兼容 | 预置旧全局 `sxg:clock`（day=42）→ 无自有键的账号读到 42；推进 3 天后**旧键逐字节不变、不被删除**，写入落在按账号键上 |
| 附 | 订单归属（ownerUserId） | A 名下 11 笔 `userId` 全为 A、B 名下 11 笔全为 B、生产经理名下 0 笔 |
| 附 | 无任务账号不空转 | 生产经理（无任务）不被推进、不产单；`advanceAllClocks` 只覆盖有任务的账号；0 账号时给 `reason='当前没有账号存在定期购任务'` |
| 附 | 显示语义（真机） | `ui-clock.mjs`：真点「推进一月」后主显示 **第 30 天**（附件账号明细可追溯到具体账号），**不是登录者自己那个永远 0 天**；「重置全部时钟」走 `modal.confirm`，确认后归零；无账号有任务时显示「第 0 天 / 本账号（生产经理老周/137****7000）· 暂无账号有定期购任务」 |

**变异测试**（全部在 `.qa-clock-verify/mutant/` 沙箱副本里做，`src/**` 一字节未动）：

| 变异 | 注入的故障 | 结果 |
|---|---|---|
| `base` | 未变异副本 | exit 0，69/69 —— 沙箱保真 |
| `N1` | 时钟写回**旧全局键**（破坏隔离） | **红 6 项** |
| `N2` | 越权：推进时**改写 session**（切换登录态） | **红 3 项**（含静态越权自查 + 动态逐字节比对） |
| `N3` | **无脑推进所有账号**（含没有任务的） | **红 4 项** |
| `N4` | 订单归属回落到会话账号（忽略 `ownerUserId`） | **红 2 项** |
| `N5` | 摘要不再按"有任务的账号"取范围（ids 清空 → selfOnly） | **红 1 项** |
| `N6` | `resetAllClocks` 不再归零"登录者自己" | 首轮 **0 项红 → 我的断言是恒真的**；补上"先把登录者自己那份推到第 7 天"的前置后 **红 1 项** ✅ |

> `N6` 是这一轮最有价值的一条：它证明**新断言也可能恒真**。变异测试的作用不是"证明我写对了"，而是**证明我写的断言能被打死**。

**"预期红"的判定方法**（Lead 要求写进文档的实例）：实现方一度声称 `plans-interaction` 的红是"基线既有红"。判定方法不是争论，而是**拿改动前的修订跑同一场景**——task-11 我留下的 `.qa-report/e2e/e2e-report.json` 记录了同一场景在**改动前** 39 场景 / 0 失败。因此"既有红"的说法不成立，那条红是**改键造成的**（`sxg:clock` → `sxg:clock:<userId>`），已由我改成按账号键读取并转绿。
→ **规则**：判定"这条红是不是既有问题"，必须拿**改动前的修订**（或其留档报告）比对；没有比对就说"既有"，等于把回归说成历史（`anti-fabricated-observation` 的工程版）。

**同类自曝（同轮）**：我给 `e2e-render.mjs` 加注释时，注释里写了反引号 —— 而那段代码**位于模板字符串内部**，反引号把模板提前截断，整份脚本 SyntaxError。是 `regression-crosscut.mjs` 的 **B 组语法自检**先报的红（`tools/e2e-render.mjs → SyntaxError`），我才没有拿着一个跑不到的 e2e 去签字。这是"语法自检"这条老坑防线的当场收益。

### 4.3 「测试冻结设计」的实例（与"判定既有红必须拿改动前修订比对"并列）

**发生了什么**：CR-05 要求「**丰富**规格参数的详细信息」。实现方交付后，`params` 恰好每个商品 7 行，还新造了 `main.js:53 EXTRA_ROUTES` 作为第二套路由注册。Lead 复核后发现根因不在实现方，而在**测试**：

| 冻结点 | 原断言 | 后果 |
|---|---|---|
| 参数行数 | `validate.mjs:1567` 标题「参数表 7 行」、`:1915` `product.params.length === 7`、`:1932` `detail.data.params.length === 7` | 实现方只能把种子数据**填成 7 行**，否则套件红 |
| 路由数 | `validate.mjs:677` `ROUTE_TABLE.length === 16` | 新页面只能绕开 `ROUTE_TABLE`，于是长出 `EXTRA_ROUTES` 这第二套机制 |

**判定方法（可复用）**：
1. 看到"实现方为了让测试变绿而**改数据/加第二套机制**"时，先怀疑**测试冻结了设计**，而不是先怪实现。
2. 问一句：这条断言锁的是**需求**，还是**当前实现的现状**？`7` 是"老商品的回退规格"，不是"所有商品的上限"；`16` 是"当时的路由数"，不是"路由数上限"。
3. 断言只锁**下界/回退口径**：`无 params → 恰好 7 行`、`有 params → 行数随数据（≥9）且分组齐全`；路由则改为**结构不变量**（唯一注册表 + 表与加载器一一对应），而不是一个魔法数字。
4. 修完要**留一道防复发闸门**：`cr05-check` 末尾的静态自查（禁止 `params.length === 7` / `ROUTE_TABLE.length, 16` 回来）+ `regression-crosscut` C 组「只能有一套路由注册机制」。

**这次一并验证到的连带事实**：解除冻结后，6 个代表商品的 `params` 是 11–12 行、4 个分组、含 `filterable` 字段；12 个老商品仍是回退 7 行（向后兼容未破）；路由 17 条且 `productsAdmin` 带 `requiresAuth + requiresRole='factory'`。

### 4.4 「覆盖率必须来自仓内套件」——临时副本冒充覆盖的实例

**发生了什么**：CR-05 第一步回执写「e2e **42/42、43/43** 全过，新增三条 products-admin 场景」。复核**在案的** `tools/e2e-render.mjs`：
- `SCENARIOS` 长度 = **39**；
- `grep products-admin` = **0 命中**。

那三条场景只活在实现方的**临时副本**里，从未提交。于是「商品管理页有 e2e 覆盖」在仓库里**根本不成立**，而回执读起来像成立。

**判定方法（三步，可复用）**：
1. **先 grep 场景名**：`grep "name: 'products-admin" tools/e2e-render.mjs` —— 0 命中就说明没落进套件；
2. **再数分母**：`grep -c "{ name: '"` 或直接跑一次看它报的"全部 N 个场景"；回执里的分母与它不一致就是信号；
3. **最后才看通过率**：分数离开分母没有意义。

**为什么它比"没有测试"更危险**：没有测试时人会谨慎；"43/43 全过"会让人跳过人工验证。它与 `anti-stale-artifact-verified` 同族 —— 一个验证了旧产物，一个验证了**不存在的产物**。

**已做的补救**：
- 4 个场景**永久写进** `tools/e2e-render.mjs`：`products-admin-desktop`（11 行分组参数 + 待办 + 批次卡）、`products-admin-mobile`（390 宽无横向溢出）、`products-admin-guard-buyer`（买家被 `requiresRole` 拦回 `#/`）、`products-admin-publish-flow`（**真点**：录货号 → 录证明 → 上架 → 徽标变「在售」且落库）。场景总数 39 → **43**，连跑 2 次全过。
- **元断言**（`cr05-check` 末组）：套件源码里必须能 grep 到这四个场景名、总数 ≥43、名字不重复 —— 将来谁删掉场景，`cr05-check` 立刻红。
- 反模式笔记：`memory/notes/anti-temp-copy-coverage.md`（建议 Lead 在 ledger 里补一行 `anti-temp-copy-coverage`）。

**顺带修掉的同族 flake**：`factory-seeded-desktop` 曾拍到**骨架屏**（stats 全是「—」）→ 把 `waitBooted()` 的判据从"boot 消失 + #view 有内容"加强为"**且 `.skeleton` 已全部消失**"，之后 43/43 连跑 2 次稳定。

---

### 4.5 「旗舰路径曾长期无覆盖」——比红更危险的绿

**发生了什么**：CR-05 第二步上线后，「定期购自动下单」这条**旗舰路径**自己走了一条没有批次规则的旁路：批次售罄时照样成交（`CR03-BATCH-BYPASS-01`）。它活了整整一轮，因为：

- `plan-check.mjs` 38 项全绿 —— 没有一条测「售罄时跑定期购」；
- `factory-flow-sim.mjs` 22 项全绿 —— 只测「采购—生产—库存」闭环，不碰买家下单；
- 我此前的 cr05-check 全绿 —— 测的是**购物车**下单，不是**定期购**下单。

**为什么容易漏**：同一个业务动作有两条入口（购物车结算 / 定期购自动下单），断言只写了一条；「批次规则」被当成购物车的属性，而不是「所有下单」的属性。

**判定方法（可复用）**：
1. 凡是「同一个业务动作有多条入口」，断言必须**逐入口**写（本例：`createOrder` 与 `createOrderFromPlan`）；
2. 修完 bug 后问一句：**「如果这个 bug 再回来，我哪条断言会红？」** 答不出来就说明还没覆盖；
3. 对「全绿」做反向体检：拿一个**故意破坏该路径**的变异去跑，绿着就是没牙（本例 `M9`）；
4. 覆盖清单按**用户故事**列（「售罄时我点定期购会怎样」），而不是按模块列。

**这一轮的补救**：`plan-check` 新增 2 条（售罄 5 个断言 + 有货对照），`cr05-check` 新增双域写回护栏 1 条；`M9` / `M10` 分别验证两条护栏有牙。

**顺带教训**：`plan-check` 一次 `runCheck` 可能补跑多个周期（`PLAN-CATCHUP-COUNT-01`），所以断言写成「与引擎返回的 `executed.length` / `preordered` 一致」，不写死 1 —— 否则换个时钟起点就假红/假绿。

---

## 5. 缺陷 / 登记发现 / 未验证清单

### 5.1 缺陷（记录 + 复现，交 Lead 派发；我不改 `src/**`）

**PII-FACTORY-01 · 生产端全局键含明文手机号（登记型，低-中）**

- **实测**：`sxg:factory:lines`、`sxg:factory:tasks`、`sxg:factory:ingested` 三个**全局键**里能搜到明文 `13800138000`。
- **根因（实测更正）**：手机号来自 **`userId` 命名口径 `u-<手机号>`**（`sxg:factory:ingested` 还把 `u-<手机号>` 拼进了去重键 `orderId|u-<手机号>:productId:specId`）。
  ⚠️ **不是** `receiver.phone` 快照落库 —— 这一条我实测排除过：在 factory 键里搜收货人姓名（`林小满`）、`receiver`、`收货人`、地址（`张江路`），**零命中**。原先"来自订单 receiver.phone 快照"的说法与实测不符，以本节为准（`anti-fabricated-observation`：带"实测"的结论必须指到一次具体运行）。
- **同源基线**：`sxg:users` 本来就是**全局**用户表，里面早就有全部演示账号的手机号 —— 所以这不是本次新增的暴露面，但 `sxg:factory:*` 确实多了一份**可枚举的副本**。
- **复现**：`"<NODE>" tools/regression-privacy.mjs`（会打印命中的键与命中值）；或起服务 → `13700137000/Sxg12345` 登录 → `#/factory` → DevTools → Application → Local Storage → 搜 `138`。
- **判据**：断言本身已写好（`--strict` 下会红）：全局键里不得出现收货人快照字段。

**CR05-SALEMODE-CONST-01 · 售罄商品的文案错成「暂无在售批次」（低-中，用户可见）**

- **现象**：某规格批次售罄时，商详提示应为「**本批次已售罄** · 可预定下一次到货」，实际显示「**暂无在售批次** · 可预定下一次到货」；「质量与证明」区块同样错成「暂无在售批次」。
- **根因**：SALE_MODE.soldOut === 'sold-out'（domain.js:713），而 product-detail.js 三处用字符串 'soldOut' 比较：:447（提示文案）、:571（库存提示）、:750（证明区块 soldOut 标记）→ 三个分支永远走 false。
- **影响**：数据没错，是**文案/状态表达错** —— 用户看到"没有批次"而不是"这批卖完了"，与用户原话要求的"显示本批次已售罄"不一致；后续消费者若按 'soldOut' 判断也会误判。
- **复现**：起本目录服务后 PORT=<端口> node .qa-cr05-verify/probe-soldout-copy.mjs（当前 exit 1，打印期望/实际与三处文件:行号）；修复后自动转绿。
- **修法建议（交实现方）**：三处改为 SALE_MODE.soldOut（或 'sold-out'）常量比较，禁止手写字符串。
- **我做了什么**：只记录 + 复现；cr05-check 与 e2e 只断言**功能**（mode=preorder、预定成功），**不把这个 bug 冻结成期望**。

### 5.2 契约性缺陷（由 e2e 真实点击发现，已由实现方修复）

**`D1-CATEGORY-SELECT-01` · 发布页分类下拉为空 → 无法发布（高）**

- **现象**：`#/demand-new` 分类下拉只有「请选择分类」一项，用户无法发布需求；控制台报 `TypeError: Cannot read properties of undefined (reading 'forEach')`。
- **根因**：`demand-new.js:69` 用 `result.data.list.forEach`，而 `mock-api.getCategories()` 返回 `{ ok, data: [...] }`（`data` 本身就是数组，没有 `.list`）。
- **修法**：兼容两种形状（`Array.isArray(result.data) ? result.data : result.data.list`）。
- **复现**：`node tools/e2e-render.mjs --port <端口> --only=demand-publish`（修复前红、修复后绿）；或打开 `#/demand-new` 看分类下拉。
- **我做了什么**：断言保留「分类下拉为空」这句失败原因（它比"表单没填全"有用得多），不把 bug 冻成期望。

**`D1-CLAIM-NO-FEEDBACK-01` · 认领后卡片消失、无任何反馈（中）**

- **现象**：生产经理点「认领」成功后，广场列表里该卡直接消失（`claimed` 不再进广场），用户看不到任何结果。
- **修法**：认领成功后跳转 `#/demand/<id>`，详情页显示「已认领」。
- **断言**：`demand-claim` 已按新行为改写（URL 变为 `#/demand/<id>` + 详情页状态 + 存储 `claim.supplierId`）。

### 5.2 登记发现（不阻断，但必须看见）

| ID | 内容 | 状态 |
|---|---|---|
| **`DEMAND-OK-LIE-01`（本轮新登记，低-中）** | `recordOrderDemand()` 在任何一行都写入失败时**仍返回 `{ok:true, lines:n}`**（外层不看内层 `record()` 的 `ok:false`）。业务无影响（旁路成立），但这是个**可观测性谎言**：将来任何「检查 ok 决定是否重试/告警」的消费方都会被骗 | 已写断言锁定「失败不得抛异常 + 不得落库」；建议修：外层把内层结果汇总（`ok = 写入成功条数 === 总条数`）。复现：crosscut K 组旁路用例 |
| **`PLAN-CATCHUP-COUNT-01`（观察，非缺陷）** | 定期购一次 `runCheck` 可能补跑**多个周期**（本例 2 笔），所以「1 次检查 = 1 笔订单」不成立 | 断言已改为「与引擎返回的 `executed.length` / `preordered` 一致」，不写死 1；口径写进 §4.5 |
| **`PERSPEC-QTY-01`（本轮新登记，低）** | `sale.perSpec[].sellableQty` 与 `soldQty` **恒为 0**：`saleStateOf()` 没把 `pickSaleBatch` 返回的这两个字段透传出来，`withSale()` 读到 `undefined` 就落成 0（实测：某规格 remaining=60，perSpec.sellableQty=0）。页面目前只用 `remaining`/`lotNo`/`cert`，所以**没有可见缺陷**；但任何按 `sellableQty/soldQty` 渲染「可售 X / 已售 Y」的新消费者会显示 0 | 已作为**数据保真观察**登记；不写红断言（避免冻结错误值）。修法：`saleStateOf` 的 batch 分支把 `sellableQty/soldQty` 一并带上 |
| `DELIVERY-GATE` ×2 | **交付夹落后于源**：`定期购/src` 缺 factory/linkage/production 等文件、多个文件哈希不同；**exe mtime 01:20 早于源最新 07:21**（≈6h） → 即"exe 里内嵌的是旧资源、不含生产端 / task-10 / task-12" | 已知未收口；**打包后必须跑 `regression-crosscut --delivery` 转绿**，这是交付门 |
| **`DESIGN-GAP-07`** | ~~生产端推进时钟不会产生新订单~~ → **task-12 已修**：时钟按账号存（`sxg:clock:<userId>`）+ 生产端 `advanceAllClocks` 逐账号推进并检查 | **已闭环**（见 §4.2 ① ②；真机复验见 `ui-clock.mjs`）。旧表述保留删除线以示历史 |
| **`CLOCK-DAY-FOOTGUN`（本轮新登记，低）** | 同一份概览里有**两个含义不同的 `day`**：`clock.day` / `clockDay` = **登录者自己**那份的天数；`clock.dayMin/dayMax` = 「有任务的账号」范围（`clockSummary().day` 也定义为 `dayMin`）。页面显示走 `clockLabel()` 用后者，所以**当前没有可见缺陷**；但任何新消费者若读 `clockDay` 就会拿到"永远停在 0"的登录者天数 | 建议：要么把 `clockDay` 重命名为 `clockOwnDay`，要么让它等于 `dayMin`；**改前需告知（会动契约）**。已写成断言冻结两种含义，防止将来被无声改掉 |
| **`TEXT-LIMIT-01`** | 完工弹层消歧把「规格标签的前导数字」当每件数量；目录里 36 个真实标签全部读得通，复合标签（如 `200g×12 盒`）会读成「合计 200 g×12 盒」 | **Lead 已裁定：保持现状不改文案**。我按要求**不动那条冻结断言**，只把它标为"已知边界"（断言里写明"当前口径就把复合标签读成这样"） |
| `AUDIT-STATS-01` | `buildStats` 有 8 个字段算出但 `factory.js` 未消费：`aggregatedTasks`、`doneBatches`、`doneQty`、`canceledBatches`、`goodTotal`、`defectTotal`、`batchCount`、`totalLines` | 审计提示（可能有意留给后续视图）；请 Lead 确认"接消费者 or 删字段" |
| **`E2E-STALE-SERVER-01`（本轮实测，已修）** | 端口 5173 上跑着**旧副本**的服务（`C:\shuangxiugou\定期购工程`，无 CR-05）。我第一次跑 e2e 时它报了 **39/39 全绿**，但那测的不是当前工程（服务端 `constants.js` 里根本没有 `productsAdmin`）。这正是 `anti-stale-artifact-verified`：验证的是旧产物 | 已给 `e2e-render.mjs` 加**新鲜度闸门**（HTTP 取回 `constants.js` 与磁盘对拍，不一致 exit 2）。实测：对 5173 → 拒绝跑（exit 2）；对 5405（本目录服务）→ 39/39 绿 |
| **`E2E-BOOT-RACE-01`（本轮实测，已修）** | `orders-auth` 偶发假红：`text=23 / bottomNav=false`，但**同一场景的截图里页面已经渲染完整**。根因是 `document.readyState=complete` 之后 SPA 还在异步播种，固定 `settle 700ms` 不够 | 给 e2e 加 `waitBooted()`（等 `#boot-placeholder` 消失 + `#view` 有内容 + `aria-busy ≠ true`）；之后连跑 2 次 39/39 稳定 |
| **`CERT-FILENAME-NORMALIZE-01`（观察，非缺陷）** | `normalizeCertFileName('data:application/pdf;base64,...')` 只做 basename 归一，返回 `'pdf;base64,...'`（不是空串）。**安全边界在 `certFileNameError`/`certCompleteError`**：该串因扩展名与 `;base64,` 双检查被拒，存不进库 | 已按真实契约写断言（不是"归一为空"而是"校验必拒"）；若将来有人绕过 `saveBatchCert` 直接写 `cert`，这层就没有第二道闸——建议保持"证明只能经 API 写入" |
| **`E2E-TEMP-COPY-COVERAGE-01`（本轮实测，已修）** | 实现方回执报「e2e 42/42、43/43，新增三条 products-admin 场景」，但**仓内在案的 `tools/e2e-render.mjs` 只有 39 个场景、`products-admin` grep 0 命中** —— 那些场景只存在于它的**临时副本**里，从未落进套件。于是「商品管理页有 e2e 覆盖」在仓库里根本不存在，而报告读起来像是存在 | 已把 4 个场景**永久写进套件**（desktop / mobile / guard-buyer / publish-flow），e2e 总数 39 → **43**，连跑 2 次全过；并在 `cr05-check` 加**元断言**（套件必须含这四个场景、总数 ≥43、名字不重复），删场景即红。反模式笔记：`memory/notes/anti-temp-copy-coverage.md` |

### 5.3 撤回过的一条结论（如实留痕）

我曾怀疑 `ingestOrders()` 的**回执**与落库不一致（回执 `lines[].status === 'streamed'`、落库为 `grouped`）。在冻结修订 `d4e864ff04db` 上重测：**回执与落库都是 `grouped`** → 该怀疑已被实测推翻，**不作为缺陷上报**（早于该修订的观察作废）。

### 5.3b 我自己的"误报/写坏"（同样留痕，防下一次）

| 我一度以为 | 实测真相 | 归类 |
|---|---|---|
| 点「推进一周」后页面时钟**没更新**（停在"第 0 天"） | 页面更新耗时 600–1000 ms，我睡 700 ms 就读了 DOM —— 是**我读早了**。逐帧采样证实 1000 ms 后为「第 7 天」且存储 `day=7` | `anti-test-own-bug`（测试脚本的时序 bug，不是产品缺陷）→ 已改成轮询 `waitFor` |
| 「结批」用例断言累计良品 3，实际 0 | 上一个用例（撤销到底）已经把流水清空 —— 是**我的用例跨小节共享状态** | `anti-cross-section-state-leak` → 结批用例改为自己重新造一条草稿，不再依赖前一个小节 |
| （task-12）"概览 `clock.day` 应该等于 `dayMin`" | 实测 `clock.day`/`clockDay` 是**登录者自己那份**的天数（`getClock()` 不带 userId），`dayMin/dayMax` 才是"有任务的账号"范围；页面显示走 `clockLabel()`（用后者）→ **UI 正确，我的假设错了** | 断言改为真实口径，并把"两个 `day` 含义不同"登记为 `CLOCK-DAY-FOOTGUN`（见 §5.2） |
| （task-12）我给 `e2e-render.mjs` 的注释里写了反引号 | 那段代码在**模板字符串内部**，反引号把模板截断 → 整份 e2e SyntaxError；被 `regression-crosscut` 的 B 组语法自检当场抓住 | `anti-backtick-in-doublequoted` 的同族（模板字符串版）→ 已在注释里写明"本段位于模板字符串内部，注释里不要出现反引号" |


### 5.4 未覆盖 / 未验证清单（不许写"全部通过"了事）

1. **`exe` 本体未验**：交付夹里的 exe 早于源（DELIVERY-GATE），因此"exe 内含生产端模块、能启动生产端"**未验证**；`verify-exe.mjs` 本轮**未跑**（它针对 exe 产物，且当前产物已过期，跑了也只验旧物）。
2. **`make-dist.mjs` / `build-exe.mjs` 的幂等性未验证**：验证手段本身会重写交付夹（`anti-verify-mutates-target`），我不在没有打包任务的窗口里动它。
3. **生产端的按钮级真交互**：本轮我补了 `ui-check.mjs`（真点时钟条四按钮、报工、撤销上次报工、完工入库），**缺口缩小但没补齐**：「生成生产任务」「接收新订单」「开工」「取消」「查看来源」这几个按钮**仍未在浏览器里真点过**；`e2e-render.mjs` 的 `#/factory` 场景依旧是"API 造数 + 渲染 + DOM 取值"。
4. **移动端仅 390px 单点**：`ui-check.mjs` 只在 1280px 桌面跑；移动端时钟条/报工弹层**未在移动断点验证**（e2e 的 `factory-seeded-mobile` 只覆盖渲染）。像素级视觉回归仍未做，跨浏览器仍只有本机 Chrome。
5. **并发与多会话未验**：同浏览器多标签同时开买家端与生产端、跨标签的存储竞态、`storage` 事件同步 —— 全未覆盖（今天新增的"生产端写库存 / 买家端读库存"更依赖这条）。
6. **容量边界未验**：`localStorage` 总配额上限、`MAX_LINES=500 / MAX_TASKS / MAX_BATCHES / MAX_INGESTED=20000` 的上限行为只覆盖了 500 行窗口这一档（`MAX_INGESTED` 20000 与 **`MAX_BATCH_REPORTS` 的切片只做了纯函数口径，没走真实存储上限**）。
7. **时间跨度**：计划时钟 365 天以外的市场演化、`dueAt` 逾期分支（`expiredPooledTasks`）、**报工时间戳与计划时钟的时间线一致性只断言了"时间戳 > 0"，没断言"等于计划时钟时刻"**。
8. **故障注入**：存储不可用/配额超限（`validate.mjs` 覆盖了非法 JSON 与无 localStorage 降级）之外，**fetch 失败、种子损坏、会话过期中途失效**未覆盖；报工写盘失败（quota）时的半写状态未验。
9. **无障碍**：键盘可达性、焦点顺序、读屏语义未验证；本轮只断言了进度条带 `role=progressbar` 与 `aria-valuenow` 属性存在（**没有断取值正确性**）。
10. **打包/签名相关**：exe 数字签名（用户已决定放弃）、杀软误报、apk 路线（`docs/11-apk-plan.md` 为调研，**无 apk 产出**）均未验证。
11. **协作类反模式无法自动化**：`anti-shared-file-clobber`、`anti-misaddressed-delegation`、`anti-read-during-write` 只能靠流程纪律（写者唯一 + 交接后复跑），不能靠断言。
12. **我没验过实现正确性本身**：我只验"断言是否可信 + 基线是否与文档一致"；实现是否符合用户原话（静息态语义、报工入参语义"本次追加"）最终仍需 Lead/用户裁定。**报工入参语义（"本次还要追加的件数"）我只验了它与实现一致，没有验它是否符合用户脑子里那句话。**
13. **时钟多账号的并发/事务性未验**：`advanceAllClocks` 是**逐账号循环写**（不是一次事务）；两个标签/两个生产端会话同时推进同一批账号时会不会互相覆盖、`resetAllClocks` 与推进交错会怎样 —— 未构造。
14. **"有任务的账号"的判定边界未验**：`accountsWithPlans()` 只看 `sxg:plans:<userId>` 非空；**已达标（done）/ 已暂停（paused）任务是否应算"有任务"**、新注册用户何时建时钟键、账号数很大（如 50 个）时的性能与键数上限 —— 未构造。
15. **旧全局键的迁移口径未验**：实现只做**只读回退**、不写回迁移；因此一个长期不推进的账号会一直读旧值。什么情况下该写回自有键（首写即迁移？）没有断言，也没与用户确认过。
16. **时钟条移动端/窄屏未验**：`ui-clock.mjs` 只跑 1280px；selfOnly 的「本账号（昵称/掩码）」明细在 390px 下是否截断、`title` 悬停提示在触屏上不可见（信息只能靠 detail 行）—— 未验证。
17. **CR-05 第二步整体未实现**（本轮范围外，故**未覆盖**）：买家商详的分组参数渲染、"预定"按钮与 `sxg:preorders` 预订单、分类/搜索的 `filterable` facets、预定履约 FIFO 与定期购跨批次联动。`docs/15 §6` 的第 4/5/6/7 条验收标准（履约、跨批次连续采购、不锁价、筛选）目前**无法验**。
18. **CR-05 的 B 端**：`ui-admin.mjs` 只做**冒烟**（三分区 + 批次卡 pending-cert + 待办条目 + 截图）；**真点链路已由 `products-admin-publish-flow` 补上**（录货号 → 录证明 → 上架 → 徽标变「在售」+ 落库校验），但**「模拟售出」按钮与售罄后的待办变化没有在 e2e 里真点**（数据层已断言），且**移动端**只验了"无横向溢出 + 关键钩子"，没有逐项比对版式。
19. **证明附件是"文件名"而非真上传**：本轮只验了「`data:`/base64/非白名单扩展名被拒」与「只存 7 个白名单字段」，**没有**验真实文件选择器/拖拽/多文件/超长文件名/同名覆盖等交互（当前实现按规格就不接收文件内容）。
20. **~~`soldQty` 与真实下单的联动未验~~ → 已覆盖**（task-18）：cr05-check 用真实 ddToCart → createOrder 链路断言「下单 → soldQty += qty → 售满自动 sold-out → 订单行带 batchIds」，并断言 product.stock 不被改写。
21. **预订单履约（FIFO 消化 / 生成正式订单 / 回填 fulfilledOrderId）未验**：第二步只做"写预定"，履约在第三步；cancelPreorder 只做了接口存在性层面的使用（预定用例里未专门断言取消后释放排队位）。
22. **createOrder 的非原子窗口未验**：pplyBatchAllocations 先扣批次、随后才写订单；若**写订单失败**（如配额），批次已扣而订单不存在 —— 本轮只验证了"校验失败 → 零写入"，没有构造"校验通过但写盘失败"。
23. **分类页 facets 的判定**（实现方自报"独立 chip 条、ilter-panel.js 未动、没分组"）：我判断**可接受的过渡，不算缺陷** —— 功能层面（多选、URL 进 pf_<key>、可回放、计数随筛选变化）已由 category-facet 场景真机验证；缺的是"与品牌/价格面板合并成一体的分组筛选面板"这一 UX 一致性。**未覆盖**：该 chip 条在 390px 下是否挤占版式、无 params 的商品在 facet 过滤下是否会被误筛（后者由实现方探针覆盖，我没有独立断言）。
24. **无 params 商品与 facet 的兼容未独立断言**：ilterable 只对结构化商品生效，老商品不应被误筛 —— 这条我只有实现方探针证据，cr05-check 未覆盖（要做需要走 ilterProducts + facets 计算，属于分类页纯函数层）。
21. **参数上限/边界未验**：`PRODUCT_ADMIN_LIMITS.MAX_PARAMS` / `MAX_GROUP_LEN` / `MAX_LABEL_LEN` / `MAX_VALUE_LEN` 的边界（超长截断、行数超限、超大分组数）只做了归一实现层面的观察，**没有**逐条构造边界用例。

---

## 6. 常规回归清单（每次改动后照做）

| 触发 | 必跑 | 目的 |
|---|---|---|
| 任何 `src/**` 改动 | `validate` → `plan-check` → `production-check` → `factory-flow-sim` → `cr05-check` → `regression-crosscut`（≈90 s） | 语义 + 老坑 |
| 账号安全 / 登录守卫 / 找回密码 / 存储降级改动 | `node tools\qa-extra.mjs` + `node tools\cr02-extra.mjs --no-browser`（≈21 s） | 守卫矩阵 / 密码锁定 / 验证码生命周期 / 注销残留 / 鉴权越权 / 整数分（基线外补充；2026-12-13 实测 107 + 50 项） |
| 参数 / 路由 / 商品模型改动 | 同上 + 核对 `cr05-check` 的**冻结解除自查**（禁止 `params.length===7`、`ROUTE_TABLE.length===16` 回来） | 防"测试再次冻结设计" |
| 任何 UI / 样式改动 | 追加 `e2e-render --port <独占端口> --out .qa-cr05-verify/e2e`（≈140 s）+ `.qa-cr05-verify/ui-admin.mjs`（商品管理页冒烟）+ 交截图 | 真渲染 + 真交互 + 横向溢出 + 视觉证据 |
| 生产端（`#/factory`）或**时钟**改动 | 追加 `verify-task10.mjs`（报工时序/兼容）+ `.qa-clock-verify/verify-task12.mjs`（时钟隔离/推进全部/无越权）+ `.qa-clock-verify/ui-clock.mjs`（显示语义真机） | 生产端与时钟专项 |
| 语义/契约变更 | 必跑**变异测试**：把新断言对应的实现故意改坏一次，确认断言真的变红（`.qa-report/mutant/`、`.qa-clock-verify/mutant/`、`.qa-cr05-verify/mutate.mjs`） | 防"改语义后旧断言变假红/新断言恒真"（`N6`、`M2` 都是这么抓出来的） |
| 交付 / 打包后 | `make-dist` → `check-runtime` → 对交付夹跑 e2e → `regression-crosscut --delivery` | 交付门（哈希对拍 + exe 新鲜度） |
| **跑 e2e 前** | 确认服务是**本目录**起的（`PORT=<p> node server.mjs`）；`e2e-render.mjs` 会自动对拍服务端与磁盘的 `constants.js`，不一致 exit 2 | 防"测了旧副本还全绿"（本轮真踩到） |
| 新增脚本 / 工具 | `regression-crosscut`（B 组语法自检、C 组注册表不变量） | 防整段脚本跑不到 / 死指针（本轮真抓到一次） |
| 判定"这条红是不是既有问题" | 拿**改动前的修订/留档报告**比对同一场景（例：`.qa-report/e2e/e2e-report.json` 证明改动前 39/39） | 防把回归说成历史（§4.2） |
| **签字前** | 算 §0.2 指纹，写进结论；指纹变了就重跑 | 防 `anti-stale-artifact-verified` |

---

## 7. 本轮我新增/升级的断言（汇总）

| 文件 | 改动 | 防的老坑 |
|---|---|---|
| `tools/regression-crosscut.mjs`（**新增**，24 项断言 + 2 条元测试） | A 元测试 2 条；B 语法自检 2 条（75 个文件）；C 注册表不变量 3 条；D 交付门 2 条（`--delivery` 判红）；E 传播 2 条；F 静默失效 2 条；G 编码行尾 3 条；H 展示消费者 2 条；I 运行时语义 7 条；J 自检可重复性 1 条（不含 D 的 2 条交付门，合计 24 条） | §3 的 A–F 全部分组 |
| `tools/regression-privacy.mjs`（**新增**，3 项断言） | 全局键无收货人快照 / 掩码口径 / 扫描口径自证；`--strict` 把登记发现判红 | PII 边界、`anti-vacuous-assertion` |
| `tools/production-check.mjs`（**升级**，后由原作者 rebase 并扩写至 40 项） | ① `streamed` → `grouped`（接收即整合，附"勿回退"注释）；② 6 条元断言（前置行数/任务落库/`createdTasks===订单数`/全 `pooled`/`qtyTotal>0`）；③ 断言口径升级为真需求语义 | `anti-false-pass`、`anti-vacuous-assertion`、`anti-presence-assertion-blind` |
| `tools/factory-flow-sim.mjs`（**升级**，22 项全绿） | ① 静息态改为 `pooledTasks>0 && queuedBatches===0 && batchCount===0`；② `generateTasks` 只做 2→1（`createdTasks===0`）；③ 键数断言 4 → 6（新增 `:ingested`/`:sequence`）；④ 落库 `grouped` + 任务真的落库 + `pooledQty===订单侧总量` | 语义变更后的假红、`anti-stale-*` 家族 |
| `docs/14-test-plan.md`（**新增/持续维护**） | 本文档 | `anti-doc-no-propagation` |
| `tools/production-check.mjs`（**task-11 扩展**，40 → **61 项**） | 新增 21 条：报工草稿语义与库存时序 7 条、报工纯函数口径 5 条（`reportSummary` 兼容 / `reportProgressText` / `validateReport` / `completionDiff` / `completionPlanText` 含局限冻结）、时钟 4 条（同源 / 推进 / 机制记录 / 静态不越权写）、报工上限切片 1 条、非 running 状态机 1 条、取消含流水批次 1 条、结批一次性入库 1 条、兼容老批次 1 条 | `anti-vacuous-assertion`、`anti-presence-assertion-blind`、`anti-fixture-bypasses-api`（夹具全走 API）、`anti-computed-but-unconsumed`（进度由 `reportSummary` 单一来源） |
| `.qa-report/verify-task10.mjs`（**新增**，17 项） | 时钟同源 / 不越权写 / **可证伪的机制探针**（工厂账号 0 任务不产单 → 给它建任务后产单 → 买家有任务但以工厂身份推进不产单）；报工全链路（草稿 / 累加 / 超报 / 非法 / 撤销 / 撤销到底 / 非 running / 取消 / 结批 / 老批次兼容） | `anti-test-own-bug`、`anti-cross-section-state-leak`、`anti-fabricated-observation`（每条结论都带实测数字） |
| `.qa-report/ui-check.mjs`（**新增**，13 项 + 4 张截图） | CDP 真点：时钟条位置与四按钮、推进一周/重置、报工弹层上限与不入库提示、超报红字 + 按钮置灰、报满提示、撤销报工、**用户那个坑的消歧**（12 盒 / 计划 1 件 → 填 12 得「超出 11 件」）、一次性入库 | `sop-cdp-real-interaction`、`sop-capture-before-claim`、`anti-presence-assertion-blind` |
| `tools/production-check.mjs`（**task-12 升级**，61 → **69 项**） | 时钟组**整体重写**并扩到 12 条：账号隔离 / 老键只读回退且不删 / 概览同源与多账号字段 / `advanceAllClocks` 各账号都产单 / 无任务账号不产单且时钟不动 + 0 账号给 reason / **无越权（session 逐字节相同）** / 订单归属 / 概览字段与页面主显示三态（一致·不一致·无任务）/ `resetAllClocks` 全部归零 / 静态不写时钟键 + 走 `*AllClocks` / 静态无 session 写入 | `anti-fixture-bypasses-api`、`anti-vacuous-assertion`（`N6` 抓出的恒真前置已补）、`anti-presence-assertion-blind`（显示口径用页面同款 `clockLabel()`） |
| `tools/plan-check.mjs`（**task-12 改 1 条**，仍 **38 项**） | `计划时钟与真实时钟解耦`：由"读旧全局键 `sxg:clock`"改为**同时断 API 视角与按账号键**（并断言旧全局键不再被写） | `anti-stale-*`（改键后旧断言会静默读到 `undefined` 而"变绿"） |
| `tools/e2e-render.mjs`（**task-12 改 1 条**，仍 39 场景） | `plans-interaction` 的时钟读法改为按账号键 + 旧键回退（原读法在改键后恒 `undefined`，造成假红） | §4.2 的"预期红"判定实例 |
| `.qa-clock-verify/verify-task12.mjs`（**新增**，15 项） | 五条硬要求 + 归属 + 无任务不空转 + 概览/显示三态 + 重置全部 | `sop-verify-subagent-claims`、`anti-fabricated-observation` |
| `.qa-clock-verify/ui-clock.mjs`（**新增**，5 项 + 3 张截图） | 真机复验：推进一月后主显示第 30 天（不是登录者的 0）、账号明细可追溯、重置全部走 `modal.confirm` 且确认后归零、无账号时标注「本账号」+ 如实说明原因 | `sop-cdp-real-interaction`、`anti-derived-display-stale` |
| `tools/validate.mjs`（**task-16 改 6 处**，仍 **162 项**） | ① 路由数 16 → **17**，并要求 `productsAdmin`（path/file/requiresAuth/requiresRole）齐备且 main.js 无 `EXTRA_ROUTES`；② 受保护路由表加 `productsAdmin`，requiresRole 路由 = {factory, productsAdmin}；③ CR-02-12 改为**回退口径**（老商品无分组 params → 恰好 7 行），并反证 6 个代表商品自定义参数 ≥9 行；④ CR-02-28 改成「回退 7 行 / 结构化按数据、≥9 行」；⑤ CR-02-37 参数行数由数据决定（结构化 ≥9 且 ≥2 组、含 filterable；回退恰 7 行），并要求 ≥6 个结构化商品；⑥ CR-02-38 结构化商品 ≥9 行 + 老商品回退 7 行 | **`anti-test-freezes-design`（新增反模式）**、`anti-vacuous-assertion`（反证结构化商品真的 ≥9 行） |
| `tools/cr05-check.mjs`（**新增 + task-18 扩展**，**34 项**） | ① 纯函数 11 条（状态机派生 / 货号 / 证明 / 附件 / 参数 / 标准 / FIFO）；② B 端状态机 10 条（两条完工路径 / 三态流转 / 货号唯一 / 证明三闸门 / 超卖 / 无二进制 / 兼容 / 权限 / 待办）；③ **买家侧第二步 9 条**：种子批次 36 条守恒 + **均分余数给第一个规格**（合成 7 件/2 规格 → 4+3）、可售三态、下单扣批次 + 订单行 `batchIds`、售罄/超量加购 `QTY_STOCK` 且**逐字节零写入**、**结算超卖失败零写入（④b）**、**双域合并 + FIFO + 按域写回**、预定 queued + planId 归属校验、legacy 兜底不写批次；④ 冻结解除自查 + 覆盖率元断言（7 个场景名、总数 ≥46） | `anti-failure-writes-backup`（④b）、`anti-vacuous-assertion`（两条完工路径 / 双域 / 余数分支都用变异验证）、`anti-fixture-bypasses-api`、`anti-presence-assertion-blind` |
| `tools/regression-crosscut.mjs`（**task-16 扩 1 条**，24 → **25 项**） | C 组新增「**路由只能有一套注册机制**」：main.js 不得出现 `EXTRA_ROUTES`/`EXTRA_PAGE_LOADERS`/运行时 push 路由，且 `ROUTE_TABLE` 与加载表严格一一对应 | `anti-test-freezes-design` 的复发闸门 + `anti-two-load-paths` |
| `tools/e2e-render.mjs`（**task-16 加闸门 / task-18 加场景**，39 → **46 场景**） | ① **服务端新鲜度闸门**；② **`waitBooted()`**（boot + `aria-busy` + `.skeleton` 三重判据）；③ **4 个 B 端场景**；④ **3 个买家侧场景**：`product-params-grouped`（4 组参数 + `spec-cert` 的货号/证明编号/机构/有效期/附件名）、`product-soldout-preorder`（买光 → 按钮 `dataset.mode=preorder` → 弹层提交 → `sxg:preorders` 出现 queued）、`category-facet`（25 个 `toggle-param` chip → URL `pf_brand=…` → 计数 18→13） | `anti-stale-artifact-verified`、`anti-temp-copy-coverage`、`sop-cdp-real-interaction`、`anti-presence-assertion-blind`（断言取值与具体文案/URL） |
| `.qa-cr05-verify/ui-admin.mjs`（**新增**，2 项 + 1 截图） | 商品管理页真浏览器冒烟：三分区、批次卡 `data-listing=pending-cert`、待办条目含「缺批次货号/合格证明」、货号输入与上架按钮存在 | `sop-cdp-real-interaction`、`anti-presence-assertion-blind` |
| `tools/validate.mjs`（**task-28 结构性重写路由断言**，162 → **163 项**） | 不再断言「共有 N 条路由」：改为 ①`name`/`path`/`pageId` 唯一；②每条路由都能在 `PAGE_LOADERS` 里找到 loader 且**指向同一个文件**；③`PAGE_LOADERS` 无孤儿入口；④路由数只保留**下界**（`>= 17`）；⑤受保护路由用**集合包含**（11 个必保护页 + 10 个必公开页），不再 `deepEqual` 全等；⑥新增 D1 四条路由的显式契约 | `anti-test-freezes-design`（路由数 16→17→21 改过两次）、`anti-two-load-paths` |
| `tools/e2e-render.mjs`（**task-28 +4 场景**，46 → **50 场景**；新增 `--only=` / `expectSession:false`） | D1 悬赏单：`demands-plaza`（**未登录**可见、卡片 ≥1、状态标签「待认领」、无认领按钮）、`demand-publish`（真填表 → 真点发布 → 跳详情 → 广场出现）、`demand-claim`（真点认领 → **跳转 `#/demand/<id>`** → 详情页「已认领」）、`demand-cancel`（真点取消 → `modal-confirm` → 「已取消」且落库 `canceled`）。另：`FACTORY_SETUP` 改为**自给自足**（清 `sxg:orders:*`、归零 `sxg:sale:batches` 的 `soldQty`）并加**种子自检**（`lines<=0` 直接抛错） | `anti-cross-scenario-state-leak`（本轮新增）、`anti-vacuous-assertion`、`sop-cdp-real-interaction` |
| `tools/cr05-check.mjs`（**task-28 修守卫正则**，仍 **35 项**） | 守卫改成**只拦等值锁死**：`ROUTE_TABLE.length === N` / `assert.equal(ROUTE_TABLE.length, N)` 判红；参数行数只允许「回退 == 7」等值，且必须同时存在「结构化 >= 9」；`params.length === N` 判红。修掉「把合法下界 `>= 17` 也当冻结」的误报 | `anti-test-freezes-design`（守卫本身也不能太粗） |
| `tools/e2e-render.mjs`（**K-03 +6 场景**，50 → **56 场景**） | 清单 / 地址 / 发布闲置三组此前**只有实现方探针、无浏览器级回归**：`templates-list`（空态引导「还没有保存过清单」→ 建一条后卡片显示名称 + `1 种商品`）、`template-use-plan`（真点「用于定期购」→ URL 变 `#/plans/edit?template=<id>` 且商品与数量 2 被预填）、`addresses-list`（2 条地址 + 默认徽标恰好 1 个且在第一条）、`addresses-set-default`（点第二条「设为默认」→ 徽标转移且存储里默认唯一）、`addresses-delete-default`（删默认 → 确认弹层 → 剩下那条自动成为默认）、`publish-idle-render`（图片区/标题/售价/**10 档时长 chip**/「当前在售 0 / 5 件」齐全；空表单点发布 → toast 报**具体文案**「至少上传 1 张商品图片」且未发布） | `anti-presence-assertion-blind`（校验文案要断具体内容）、`anti-cross-scenario-state-leak`（每个场景自带 seed + 导航） |
| `tools/plan-check.mjs`（**task-22 +2 条**，38 → **40 项**） | ①「批次售罄时跑定期购」：不下单（`executed` 为空）/ 订单与两域批次**逐字节不变** / 转 `queued` 预订单且 `planId` 指回该计划 / `preordered` 计数 = 预订单条数 / 日志留 `preordered`；②「有货对照」：成交、`soldQty` 增量 = 件数 × 笔数、订单行 `batchIds` 指向被扣批次 | `anti-flagship-path-uncovered`（本轮新增）、`anti-vacuous-assertion`（先断言「真的售罄了」） |
| `tools/cr05-check.mjs`（**task-22 +1 条**，34 → **35 项**） | ⑧「双域写回污染护栏」：反复「生成批次 → 打开商品管理」3 轮，`sxg:factory:batches` 与 `sxg:sale:batches` **条数与内容逐字节不变**，持久化文本里 `__key` / `__source` 命中 **0 次** | `anti-failure-writes-backup`、`anti-stale-artifact-verified` |
| `tools/regression-crosscut.mjs`（**task-22 +10 条**，25 → **35 项**，新增 `checkAsync`） | K 组 P0：周一为界（周日 23:30 vs 周一 00:30）、跨年周 `2027-01-01 → 2026-W53` 往返、月/季/半年/年边界、`rollup` 跨月归属、`prune` 26 周（30 → 26，removed=4）、写入即裁剪、`computeVolatility` 数据不足/全零 → `available:false` 且**不返回数值**、`seriesOf` 补零、`getVolatility` 接口层、**旁路性**（存储门面抛错时下单/预定仍成功）；另 `check()` 拒绝 async 回调 | `anti-unreviewed-module`、`anti-async-check-vacuous`（本轮新增）、`anti-silent-bypass-broken` |
| `.qa-cr05-verify/mutate.mjs`（**新增**） | 4 个变异：结批只取本次数（M1）/ 上架跳过证明校验（M2）/ 去掉超卖闸门（M3）/ 货号判重失效（M4）；base 沙箱保真 | `anti-verify-mutates-target`、`sop-meta-assert-fixture` |
| `.qa-cr05-verify/probe-step2.mjs` / `probe-step2b.mjs`（**新增**） | 第二步事实探针：种子批次 36 / 守恒 / 均分余数 / 双域合并 / 下单扣批次 / 售罄 / 预定 / legacy（只读事实，不出断言） | `anti-fabricated-observation`（先测再说） 
| `.qa-cr05-verify/probe-soldout-copy.mjs`（**新增**） | **已知缺陷的活体复现**：售罄后断言提示文案必须是「本批次已售罄」；当前 exit 1（实际「暂无在售批次」），修好后自动转绿 | `anti-presence-assertion-blind`（文案要断内容，不是断"有提示"） 
| `.qa-cr05-verify/mutate.mjs`（**task-18 扩到 8 个变异**） | M1 结批只取本次数 / M2 跳过证明校验 / M3 去超卖闸门 / M4 判重失效 / **M5 只读 sale 域** / **M6 失败路径先扣批次** / **M7 FIFO 反序** / **M8 均分丢余数**；base 沙箱保真 | `anti-verify-mutates-target`、`sop-meta-assert-fixture` 

---

## 8. 附录：日志与产物

| 路径 | 内容 |
|---|---|
| `.qa-cr05-verify/*.log` | **本任务（task-16）** 的全量原始输出：validate / plan-check / production-check / factory-flow-sim / regression-crosscut / regression-privacy / cr05-check / e2e-render（5405 两次）/ ui-admin |
| `.qa-cr05-verify/mutate.log` + `mutant-{base,M1,M2,M3,M4}.log` | CR-05 变异测试原始输出（base 绿 + 4 个变异全红） |
| `.qa-cr05-verify/mutant/` | 变异沙箱（5 个副本目录，**不影响源**） |
| `.qa-cr05-verify/ui/products-admin.png` | 商品管理页冒烟截图（三分区 + pending-cert 批次卡 + 待办「缺批次货号/合格证明」） |
| `.qa-cr05-verify/ui-admin.log` / `mutate.log` | 页面冒烟与变异测试的控制台输出 |
| `.qa-cr05-verify/e2e-fresh/` / `e2e-run2/` | 对**本目录服务**（5405）的 e2e 报告（39 场景 → task-18 后 43 场景） |
| `.qa-cr05-verify/e2e-admin*/` | task-18 的 B 端场景报告（43/43，连跑 2 次）与截图/outline |
| `.qa-cr05-verify/e2e-final-1/` / `e2e-final-2/` | task-18 最终 46 场景报告（连跑 2 次 46/46）与全部截图 |
| `.qa-highfix-verify/*.log` | **task-22** 全量原始输出：validate / plan-check / production-check / factory-flow-sim / regression-crosscut / regression-privacy / cr05-check / e2e-render（46 场景） |
| `.qa-highfix-verify/mutate.log` + `mutant-M{9..14}.log` | task-22 变异证据：M9 定期购跳过批次规则 / M10 读路径重新写库 / M11 波动性假数值 / M12 裁剪失效 / M13 旁路被破坏 / M14 周界错位 |
| `.qa-highfix-verify/mutant/` | 6 个变异沙箱副本（**不影响源**） |
| `.qa-highfix-verify/e2e/` | 本轮 46 场景 e2e 报告与截图 |
| `.qa-cr05-verify/probe-soldout-copy.log` | 已知缺陷复现实录（期望/实际 + 三处文件:行号） |
| `.qa-cr05-verify/probe-state.mjs` | CR-05 现状探针（路由数 / 18 个商品的 params 行数、分组、filterable、standards） |
| `.qa-clock-verify/*.log`（上一轮） | task-13 的时钟验证与 N1–N6 变异证据 |
| `.qa-report/*.log`（上上轮） | task-11 的 9 个套件输出与 4 张截图（含 `e2e/e2e-report.json` —— 判定"既有红"的比对依据） |
| `.qa-qa/*.log`（更早） | task-7/8 的基线与变异证据 | 改回 1 件 → 「与计划数量一致」，确认可用 |
| `.qa-report/ui/ui-check.json` | 浏览器验证的结构化结果（前置、弹层文案、时钟快照） |
| `.qa-report/e2e/` | e2e 报告 JSON 与 39 场景截图 |
| `.qa-qa/`（上一轮） | task-7/8 的基线与变异证据，保留备查 |
| `.qa-qa/e2e/` | e2e 报告 JSON 与截图 |
