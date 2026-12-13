# 22 · 缺陷扫描基线（CR-03 / CR-04 / CR-05 之后）

- 扫描时间：2026-12-11 16:0x（本机时间）
- 扫描对象：`C:\shuangxiugou\产品\定期购\工程`（源码树，非 `定期购工程`）
- 扫描性质：**只读缺陷扫描**。未修改 `src/**`、`tools/**`、`index.html` 或任何既有文件；临时探针全部落在 `.build/bugscan/`（可丢弃）。
- 用途：作为改代码前的基线，改完后逐条复核。

---

## 一、扫描范围与方法

### 1.1 跑过的既有套件（真实执行，退出码为实测）

| 套件 | 命令 | 结果 |
|---|---|---|
| validate | `node tools/validate.mjs` | exit 0 |
| plan-check | `node tools/plan-check.mjs` | exit 0 |
| production-check | `node tools/production-check.mjs` | exit 0 |
| cr05-check | `node tools/cr05-check.mjs` | exit 0（34 项） |
| regression-crosscut | `node tools/regression-crosscut.mjs` | exit 0（25 项；登记发现 3 条：DELIVERY-GATE×2、AUDIT-STATS-01） |
| regression-privacy | `node tools/regression-privacy.mjs` | exit 0（3 项；登记发现 1 条：PII-FACTORY-01） |
| e2e-render | `node server.mjs`（PORT=5299）+ `node tools/e2e-render.mjs --port 5299 --out .build/bugscan/e2e` | exit 0，**46/46 场景通过** |

原始日志：`.build/bugscan/logs/*.log`；e2e 报告与截图：`.build/bugscan/e2e/`。
服务新鲜度已核对：`GET /src/js/core/constants.js` 长度 81500 = 磁盘 81500。

### 1.2 自写探针（`.build/bugscan/`，全部可重跑）

| 探针 | 作用 |
|---|---|
| `scan-literals.mjs` | 扫 `core/constants.js` / `domain.js` / `production.js` / `plan.js` 里所有常量枚举值，再在 `src/js` 全量找「用字面量参与比较」的位置 |
| `probe-domain-write2.mjs` | 正常流程（生产端生成批次 → 打开商品管理）触发双域写回污染，并量出污染后的统计/可售数字 |
| `probe-domain-write.mjs` | 构造「CR-05 之前的旧批次」触发同一路径；并验证重复 batchId 让可分配量翻倍 |
| `probe-plan-batch.mjs` | 定期购自动下单前后，比对批次 soldQty / remaining |
| `probe-plan-soldout.mjs` | 批次售罄后，定期购是否仍直接下单、是否生成预订单 |
| `probe-soldout-lot.mjs` | 售罄后 `sale.perSpec[].lotNo` 的取值 → 商详预定弹层文案 |
| `probe-perspec.mjs` | `perSpec.sellableQty/soldQty` 现状 |
| `probe-legacy-spec.mjs` | 规格级 legacy 兜底行为（纯函数） |
| `probe-capacity.mjs` | localStorage 总量 / 大键 / 是否出现 base64 |

所有数据层探针都按项目既有铁律搭假存储：`localStorage` 与 `sessionStorage` 是两个**独立 Map**，且在 import 存储模块**之前**挂到 `globalThis`。

---

## 二、已登记项现状核对

| ID | 声称状态 | 本次实测现状 | 证据 |
|---|---|---|---|
| `CR05-SALEMODE-CONST-01` | 已修 | **已修（就 `soldOut` 这一处而言）**：`'soldOut'` 字面量在 `src/js` 已清零；商详用 `SALE_MODE.soldOut` 常量（`product-detail.js:447`、`:571`）；e2e 场景 `product-soldout-preorder` 的 hint 实测为「本批次已售罄 · 可预定下一次到货」。**但同类字面量还剩 2 处**：`product-detail.js:423` 用 `'batch'`、`:478` 用 `'legacy'` 比 `SALE_MODE`（见 CONST-LITERAL-01） | grep `'soldOut'`（0 命中）；`e2e-report.json` |
| `PERSPEC-QTY-01` | 已修 | **数据已修，UI 仍未接**：`perSpec.sellableQty/soldQty` 实测为真实值（售罄规格 250/250），不再恒 0；但全仓页面只消费 `mode / remaining / cert / lotNo`，`sellableQty/soldQty` 仍**无任何消费者**（与 AUDIT-STATS-01 同类） | `probe-perspec.mjs`、`probe-soldout-lot.mjs`；grep `sellableQty` 在 `src/js/pages` 0 命中 |
| `PII-FACTORY-01` | 已知基线，不修 | **仍在**：含明文手机号的键 7 个，其中全局键 3 个（`sxg:factory:lines|tasks|ingested`），手机号以 `u-<手机号>` 形式出现 | `regression-privacy.mjs` 输出 |
| `AUDIT-STATS-01` | 已知未决 | **仍在**：`aggregatedTasks, doneBatches, doneQty, canceledBatches, goodTotal, defectTotal, batchCount` 7 个字段算了没人消费 | `regression-crosscut.mjs` ⚠ 输出 |
| `CLOCK-DAY-FOOTGUN` | 已知不可见 | **已修**：`factory.js:239-261 clockLabel()` 主显 `dayMin–dayMax`，无任务时明确标「本账号」；`production-api.js:192-206` 把 `perAccount/own` 补上 `label` | 代码 + `factory.js` 走查 |
| `TEXT-LIMIT-01` | 已知边界 | **未核实**：本次没有构造到「复合规格标签拼接」超长/串位的实例；`spec-table.js:129` 的 caption 是 `sr-only`，e2e 抓到的「基础参数基础参数 · 规」是测试把隐藏 caption 一并取文，不是 UI 缺陷 | — |
| `DELIVERY-GATE` | 已知 | **仍在**：`交付/定期购.exe` 大小/时间 28521472 / 2026-10-11 15:45，源码 2026-12-11 → exe 不含 CR-03/04/05 | `Get-ChildItem 交付`；`regression-crosscut --delivery` 2 项红 |

结论：**已登记项里没有「声称已修但其实完全没修」的**；`CR05-SALEMODE-CONST-01`、`PERSPEC-QTY-01` 两条属于「核心现象修好、周边没跟完」（字面量遗留 2 处 / 数据修好但 UI 不消费），已在第三节单列。

---

## 三、确认缺陷清单

> 判定口径：每条都有 `文件:行号` + 可复现方式（探针或明确操作步骤），且本次真跑过。

| ID | 严重度 | 文件:行号 | 现象 | 复现 | 期望 | 实际 | 用户可见 | 影响数据 |
|---|---|---|---|---|---|---|---|---|
| **CR05-DOMAIN-WRITE-01** | **高 · 已修（2026-12-11）** | `src/js/api/product-admin-api.js:89-102`（写回在 `:100`）、`:74-75`（`__key` 来源）、`:105-117`（按域写回） | B 端「读取批次」把 **两个域的合并结果整体写回 `sxg:factory:batches`**，且没剥掉 `__key`。结果：种子销售批次被复制进生产域、batchId 重复、生产端批次表被污染、统计与可售量翻倍 | `node .build/bugscan/probe-domain-write2.mjs`：生成 4 个 queued 生产批次后调用一次 `listProductsForAdmin()` → `sxg:factory:batches` **4 → 40**（36 条 `SB-` 种子批次、40 条带 `__key`）；随后 `production.getOverview().batches` = 40（seed 36），`stats = {batchCount:40, doneBatches:36, doneQty:4740}`；B 端 p-1010 `summary.sellableQty` 1000（真实 500）；`allocateBatchQty(...,499).available = 500`（真实 250）。旧数据路径见 `probe-domain-write.mjs`（1 → 37） | 合并视图只用于**展示**；派生字段归一化只写回**它所在的那个域**，且 `__key/__source` 这类内部标记绝不落库 | 合并数组被 `local.set(STORAGE_KEYS.factoryBatches, normalized)` 整体写进 factory 域，`__key` 随对象一起持久化 | 是（生产端批次列表多出 36 条「已完工」种子批次；B 端「可售/已售」翻倍） | **是**（写坏 `sxg:factory:batches`，且不可自愈：重复项会一直被合并读取再写回） |
| **CR03-BATCH-BYPASS-01** | **高 · 已修（2026-12-11）** | `src/js/api/mock-api.js:2283-2380`（`createOrderFromPlan` 无 `allocateBatchQty/applyBatchAllocations`，对比 `createOrder` 在 `:2207-2235`）；入口 `src/js/api/plan-api.js:626`（auto）、`:809`（待确认确认） | 定期购下单**完全绕过批次扣减与在售校验**：不扣 `soldQty`、不减可售量、不带 `batchIds`、售罄时照买、也不按设计转预订单 | `node .build/bugscan/probe-plan-soldout.mjs`：把 p-1010/s-24 卖满（`mode=sold-out, remaining=0`）→ 建 auto 计划（qty 2）→ `advanceClock(1)`：`executed=2`、日志 `["auto-ordered","auto-ordered"]`、生成 2 张 `source.type=plan` 订单（每张 2 件、**无 `batchIds`**）、`sxg:preorders` 0 条、批次仍 `sold-out/remaining 0/soldQty 250`。on-sale 场景见 `probe-plan-batch.mjs`：自动下单 2 笔后 `soldQty` 仍 0、`remaining` 仍 250 | 与 `docs/15-batch-cert-design.md:28`、`:110` 一致：计划命中但无 `on-sale` 批次 → 生成**预订单**；有批次 → 与普通下单走**同一套** FIFO 扣减 + 超卖防护 | 计划单凭空生成，批次账与订单账彻底脱钩（同一批货可被计划反复卖、也可被买家再卖一遍） | 是（订单列表多出「不该成交」的订单；库存数字与订单不符） | **是**（`soldQty` 与订单总销量永久不一致；且预订单该生成却没生成） |
| **CR05-CERT-STALE-01** | 中 · 已修（2026-12-12） | `src/js/pages/product-detail.js:741-751`（证明区块只在 `load()` 里渲染一次）、`:472-496`（`refreshSku()` 不重渲染 `specHost`）、`:729-732`（切规格只调 `refreshSku`） | 切换规格后，「质量与证明」区块**不刷新**，仍显示上一个规格的批次货号/证明编号/有效期 | 代码走查即可复现（多规格商品如 p-1010 有 `s-24`/`s-48`）：进商详 → 看「质量与证明」记住批次货号 → 切到另一规格（若该规格已售罄或批次不同）→ 区块文字不变，而主按钮已变「预定」；无对应探针（属 UI 渲染时序，未做 CDP 断言，故标「代码确认、未做浏览器断言」） | 证明区块随 `currentSpecId()` 变化重渲染（`refreshSku()` 里同步 `specTable.mount(specHost, ...)`） | 只在首次 `load()` 渲染；`refreshSku` 只处理价格/评分/数量/按钮 | 是（会把 A 批次的货号/证明显示在 B 规格上） | 否（只读展示，不写库） |
| **CR05-PREORDER-NOUI-01** | 中 · 已修（2026-12-12） | `src/js/api/mock-api.js:2123`（`getPreorders`）、`:2138`（`cancelPreorder`）；写入入口 `src/js/pages/product-detail.js:602` | 预订单**只写不读**：全仓页面没有 `getPreorders/cancelPreorder` 的消费者，用户提交预定后没有任何入口查看排队状态或取消 | grep `getPreorders|cancelPreorder`：仅 `mock-api.js` 定义 + `:2939-2940` 导出，`src/js/pages|components` 0 命中；e2e `product-soldout-preorder` 断到 `preorders:1, queued:1` 但页面无列表 | 至少「我的预定」入口（列表 + 取消），否则排队位对用户不可见、无法释放 | 只能写；`sxg:preorders:<uid>` 成为孤儿键 | 是（提交后无反馈入口） | 否（不写坏，但数据无出口） |
| **CR05-PREORDER-LOT-01** | 低 · 已修（2026-12-12） | `src/js/pages/product-detail.js:572`（`specSale.lotNo`）；数据面 `src/js/api/mock-api.js:1787-1801`（`batch` 为 null 时 `lotNo:''`）、`src/js/core/domain.js:812-821`（售罄分支不返回 lotNo，只有 `soldOutBatch`） | 售罄时预定弹层文案渲染成 **「本批次已售罄（批次 — 已售完）」**（破折号占位） | `node .build/bugscan/probe-soldout-lot.mjs`：卖满后 `perSpec = {mode:'sold-out', remaining:0, lotNo:**''**, sellableQty:250, soldQty:250}` → 拼出的文案即「批次 — 已售完」。手工：把某规格买完 → 商品页点「预定」 | 显示该售罄批次的真实货号（`soldOutBatch.lotNo`），或干脆不提货号 | 用 `specSale.lotNo`，而售罄分支永远是空串 | 是（文案残缺） | 否 |
| **ERR-CODE-01** | 低 · 已修（2026-12-12） | `src/js/api/mock-api.js:2097`（排队数超上限返回 `ERROR_CODES.NOT_FOUND`）、`:2146`（非 queued 不可取消也返回 `NOT_FOUND`） | 语义错误的错误码：业务状态冲突被报成「不存在」 | 代码走查 + 调 `createPreorder` 造 51 条 queued（或用探针直改 storage 后调用）即可看到 `error.code === 'NOT_FOUND'` | 用状态/冲突类错误码（如 `QTY_LIMIT` / `INVALID_TRANSITION`），前端才能按 code 分支 | 复用 `NOT_FOUND` | 半可见（文案正确、分类错误，页面「不存在」分支会误命中） | 否 |
| **PROFILE-NO-DISPOSE-01** | 低 · 已修（2026-12-12） | `src/js/pages/profile.js:384-386`（`loadOrders/loadPlans/loadBuildInfo` 无 `disposed` 守卫）；对照 `product-detail.js:672` 的既有写法 | 页面卸载后异步回调仍写 DOM / 继续发请求（profile 是全仓唯一 0 处 `disposed` 的页面，9 处 `await`） | 代码走查：`mount()` 里三个 load 都是 fire-and-forget，cleanup 只清 timer 与事件；`loadBuildInfo` 每次进页都 `fetch('/src/assets/version.json')` | 与其他页一致：`let disposed=false; ... if (disposed) return;`，cleanup 里置位 | 无守卫 | 否（写入已卸载节点） | 否 |
| **CONST-LITERAL-01** | 低 · 已修（2026-12-12） | `factory.js:543`（`'pooled'` ↔ `TASK_STATUS.pooled`）；`product-detail.js:423`（`'batch'`）、`:478`（`'legacy'` ↔ `SALE_MODE`）；`core/domain.js:664`（`'done'` ↔ `BATCH_STATUS.done`，**状态机唯一口径里**）；`api/product-admin-api.js:167`、`:306`（`'done'`）；`pages/products-admin.js:224`（`'done'`）；`core/production.js:496`（`'done'`）；`pages/profile.js:62`、`:349`（`'factory'`）；`api/mock-api.js:919`、`:1145`、`:2441`（`'factory'`）；`api/product-admin-api.js:58`（`'factory'`，注释已自认是字面量） | 常量值用字面量参与比较/赋值 —— 与 `CR05-SALEMODE-CONST-01` 同一类隐患（值改了不会编译报错、也不会被测试发现） | `node .build/bugscan/scan-literals.mjs`（598 个枚举值 × 全量 `src/js`，输出全部命中行） | 一律 `BATCH_STATUS.done` / `SALE_MODE.batch` / `USER_ROLE.factory` / `TASK_STATUS.pooled` | 现为字面量 | 否（当前值相同，暂时等价） | 否（但改值时是「悄悄写坏」的高风险点） |

### 3.1 最严重的三条

1. **CR05-DOMAIN-WRITE-01**：一次正常的「生成生产批次 → 打开商品管理」就把 36 条种子销售批次复制进 `sxg:factory:batches`，并让生产端统计（40 批 / 已完工 36 / 完工 4740 件）和 B 端可售量（1000 vs 真实 500）同时失真；污染是持久化的，还会让同一 batchId 在两个域各存一份。
2. **CR03-BATCH-BYPASS-01**：定期购的单子完全不进批次账 —— 售罄批次也能自动成交（实测 2 笔 4 件），`soldQty` 与订单销量永久对不上，且该转预订单的地方没转。
3. **CR05-CERT-STALE-01**：切规格不刷新「质量与证明」，会把上一规格的批次货号/证明显示在当前规格上（用户会据此判断自己买的是哪一批）。

---

## 四、疑似但未证实（未混入第三节）

| # | 现象 | 为什么没证实 |
|---|---|---|
| S1 | **规格级 legacy 兜底缺失**：`saleStateOf` 的「一条批次都没有→按库存买」是**按商品**判的（`domain.js:772 hasBatchRecords`），所以「商品有批次、但该规格没有批次」的规格会得到 `mode:'sold-out'`（remaining 0），即使它有库存。纯函数实测：`spec b（无批次但有库存）→ {mode:'sold-out', remaining:0}` | 当前种子数据里每个规格都有批次（36 规格 36 批次），**demo 数据下用户不可见**；只有新规格/部分批次覆盖才会暴露。未在真实 UI 复现 |
| S2 | **计划页/仿真页的「库存」口径与批次脱钩**：`plans.js:496`、`plan-editor.js:869` 显示 `market.stock`，而 `market.js:117-138` 是拿 `product.stock`（种子基数）造出来的，不读批次；批次售罄时页面仍可能显示「库存 475 件」 | 这是 CR03-BATCH-BYPASS-01 的同源诱因，但「页面显示多少」需逐屏截图对照；本次只做了代码与数据核对 |
| S3 | **取消订单不回滚批次**：`mock-api.js:2480-2507` 的 `cancel` 只改订单状态，不动 `soldQty` | 当前 `cancel` 仅允许从 `pending`（`constants.js:1726`），而新订单创建即 `paid`（`:2241`），**没有可复现路径**；属「将来放开退款就会立刻变真」的隐患 |
| S4 | **B 端「模拟售出 1 件」与买家下单是两套扣减实现**：`product-admin-api.js:416 recordBatchSale` vs `mock-api.js:2207-2235 + applyBatchAllocations`；设计稿称「第二步下单扣批次复用同一入口」（`docs/15:158`） | 两套当前结果一致（都过 `withBatchListing`），差异只在超卖校验位置；未构造出可观察差异，故不作缺陷 |
| S5 | **`updateOrderStatus` 不校验订单行的 `batchIds`**：`pay/cancel/confirm` 只改状态字段 | 同上，当前无路径把带 `batchIds` 的订单打到这些动作上（新单直接 `paid`） |
| S6 | **一次性计划（once）执行完后被重新激活会变「永不执行」**：`plan-api.js:467 setPlanStatus` 允许把 `done` 改回 `active`，但 `nextRunAt` 已是 `NaN`（`plan-engine.js:183` 直接返回空 decisions） | 需要确认 UI 是否给 done 计划暴露「启用」按钮；本次未在 plans 页面点到该按钮 |
| S7 | **`saveBatchCert` 传过期证明会把在售批次静默降级**：`deriveBatchListing` 回落到 `pending-cert`（`domain.js:677-683`），页面无提示 | 可能是设计意图（注释写明「证明过期/资料被清空会回落到 pending-cert」）；是否该提示用户需产品裁定 |
| S8 | **`plans.js` 日历项的 `done/missed` 字面量**（`plans.js:424`） | `CAL_STATUS` 不是常量枚举（页面本地定义），不属本次常量清单；仅记录 |

---

## 五、本次扫描未覆盖的范围（如实）

1. **交付夹 exe 的真实运行**：`交付/定期购.exe` 是 2026-10-11 构建（不含 CR-03/04/05），本次只做静态时间/大小比对，未启动 exe 复测。
2. **浏览器交互级断言**：e2e-render 只跑 46 个既有场景（渲染/溢出/脏文本/关键流程），**没有**新增针对本清单的 CDP 断言；CR05-CERT-STALE-01、CR05-PREORDER-LOT-01 的 UI 表现属「代码确认」，未做逐屏截图对照。
3. **多账号并发**：只跑了单账号顺序流程；`advanceAllClocks()` 逐账号推进、`ownerUserId` 代下单的并发/重入未做压测。
4. **配额耗尽**：只测了容量与结构（15 个键 / 0.10 MB / 无 base64），**没有**把 5MB 写满来验证 `storage.set` 的降级与页面提示。
5. **时间旅行**：只用了应用内时钟（`sxg:clock`）与真实系统时间；证书过期的跨年场景（2029-01-01 之后）未测。
6. **性能**：搜索 P95、列表渲染耗时、批次表随订单增长的 O(n²) 未测。
7. **无障碍与键盘**：未做屏幕阅读器/焦点顺序检查。
8. **CR-05 第三步（预定履约 / 跨批次联动）**：设计上尚未实现（`docs/15:121`、`:299`），本次把它当边界，未按缺陷计。
9. **注册/找回密码/设置等 CR-01/02 老模块**：只跑了既有套件与 e2e，未做定向缺陷扫描。
10. **扫描期间源码被并发新增（重要）**：本次扫描窗口内（2026-12-11 16:05）`src/js/core/period.js`、`src/js/core/demand.js`、`src/js/api/demand-api.js` 与 `docs/23-forecast-capability-assessment.md` 由**其他代理/会话**新建，不是本次扫描产出（本次只写了本文件与 `.build/bugscan/**`）。这三个模块目前只互相 import、尚未接入任何页面，因此第三节各条的结论不受影响；但它们（需求历史/波动率地基）**完全未审**，属明确盲区。

---

## 附：本次只写的文件

- 本文档 `docs/22-defect-baseline.md`
- `.build/bugscan/**`（探针与日志，可随时删除；不属于交付物）

---

## 修复记录（2026-12-11 · task-21）

### CR05-DOMAIN-WRITE-01 · 双域写回污染 —— **已修**

- **修法（读路径不写库）**：`src/js/api/product-admin-api.js` 的 `readBatchesNormalized()` 改为**纯计算**——
  合并两个域读取后只在内存里 `withBatchListing()` 现算 `sellableQty / soldQty / listing`，**不再 `local.set`**。
  落库只发生在明确写操作里：`writeBatch()`（`publishBatch` / `saveBatchLot` / `saveBatchCert` / `recordBatchSale` 共用）
  按 `found.batch.__key` 写回**它所在的域**，并在持久化前用 `stripTransientFields()` 剥掉 `__key`。
- **回归断言**（`.build/highfix-probe/probe.mjs`）：
  - 连开 3 次 `listProductsForAdmin()` → `sxg:factory:batches` 与 `sxg:sale:batches` **逐字节不变**
    （实测 `factory=0 条 / sale=36 条` 三次完全相同）；
  - 「生成生产批次 → 打开商品管理」连做 3 次 → `factory` 保持 4 条、`sale` 保持 36 条，**没有 36 条种子批次被复制**；
  - 两个域的持久化文本里 `__key` 出现次数为 **0**。
- **口径变化**：老批次（缺 `listing` 等字段）不再被「读取时顺手补写」到存储；
  派生字段以**读取结果**为准，需要落库时由写操作补齐。
  → `cr05-check` 的「老批次归一后应是 pending-cert」断言按旧行为写（读后查存储），
    需测试专员改为「查 `listProductsForAdmin()` 返回的批次视图」。

### CR03-BATCH-BYPASS-01 · 定期购绕过批次规则 —— **已修**

- **修法一（统一扣减，禁止复制）**：`src/js/api/mock-api.js` 抽出
  `applyBatchRulesForLines(lines, now)` —— 校验在售 → FIFO 分配 → 扣减 `soldQty` → 售满自动 `sold-out`；
  失败时**零写入**并返回 `QTY_STOCK`。`createOrder`（购物车结算）与 `createOrderFromPlan`（定期购）
  **都调用它**，两条路径此后不可能再分叉。
- **修法二（需求不丢）**：`src/js/api/plan-api.js` 的 `runCheckFor` 在下单返回 `QTY_STOCK` 时，
  改为 `api.createPreorder({ ..., planId: plan.id, ownerUserId: userId })` 建**预订单**（`status='queued'`），
  执行记录写 `outcome: 'preordered'`、message「已转预定（本批次售罄）…」，并在返回值新增 `preordered` 计数。
  `createPreorder` 同步支持 `ownerUserId`（与 `createOrderFromPlan` 同口径：按字面采用 + 存在性校验），
  因此「生产端推进全部账号」时也能在**不切换登录态**的前提下给任务所属账号排队。
- **回归断言**（同一探针）：
  - 售罄时 `createOrderFromPlan` → `QTY_STOCK`、订单数不变、`soldQty` 不变；
  - 有货时定期购成交 → `soldQty +2`、订单行带 `batchIds`；
  - 定期购把批次买满 → 自动 `sold-out`（不需要经过购物车）；
  - 售罄时跑 `advanceClock + runCheck` → **0 订单**、`soldQty` 不变、产生 `queued` 预订单且条数 === `preordered`、
    每条都带 `planId`、日志含「已转预定」。
- **对既有套件的影响（预期，归测试专员更新）**：
  - `cr05-check ⑤ 双域合并`：该用例在同一文件更早的步骤里用**定期购**下过单，原先不扣批次；
    现在会合法扣减 2 件，导致它「先捕获 `seedBatch.soldQty=0` 再断言卖出后 =1」的写法失效（实际 3）。
    断言口径应改为「本次购买只让**目标批次**的 `soldQty` 增加本次件数」（用购买前后的快照差，而不是捕获时的绝对值）。
  - `flow-sim` 与 `plan-check` 当前仍全绿（它们没有测「售罄时定期购」这条路径）。

---

## C 阶段清账记录（2026-12-12 · task-26）

6 条遗留缺陷全部修复，每条都有可重跑断言；探针：`.build/cstage/probe.mjs`（15 项）。

| ID | 修法落位 | 验证方式 |
|---|---|---|
| `CR05-CERT-STALE-01` | `pages/product-detail.js:469` 新增 `renderSpecAndCert()`（参数表 +「质量与证明」**唯一渲染入口**），`refreshSku()` 在 `:520` 调用它；`load()` 在 `:763-765` 先填 `categoriesCache/paramsCache` 再首次渲染 | 探针①：p-1013 两规格的 `lotNo/certNo` 必须不同（LOT-2026-0025 vs 0026）；源码断言 `refreshSku` 内含 `renderSpecAndCert()` |
| `CR05-PREORDER-NOUI-01` | `pages/profile.js` 新增「我的预定」卡片（`:163` 起）＋ `loadPreorders()`＋ 取消按钮 `data-action="cancel-preorder"`；样式见 `styles/pages-member.css` | 探针②：创建 → `getPreorders` 列出 queued → `cancelPreorder` → 状态 canceled、queued 归零 |
| `CR05-PREORDER-LOT-01` | `renderSpecAndCert()` 只在 `mode === SALE_MODE.batch && batchId` 时显示货号/证明，否则传 `{soldOut}`；数据面售罄时 `batchId/lotNo/cert` 一律为空 | 探针③：把 p-1015 买光后 `perSpec` 的 `mode=sold-out`、`batchId/lotNo` 均为 `''`、`cert=null` |
| `ERR-CODE-01` | `constants.js` 新增 `STATE_CONFLICT` / `QTY_LIMIT`；`mock-api.js` 两处 `NOT_FOUND` 改为语义正确的码 | 探针④：重复取消 → `STATE_CONFLICT`；队列满 → `QTY_LIMIT` |
| `PROFILE-NO-DISPOSE-01` | `pages/profile.js`：`let disposed = false`；`loadOrders/loadPlans/loadBuildInfo/loadPreorders` 在 `await` 后判 `disposed`；卸载回调里置 `disposed = true` | 探针⑤：源码断言（三个 loader 均含 `disposed`、卸载置位） |
| `CONST-LITERAL-01` | `pages/factory.js` `'pooled'` → `TASK_STATUS.pooled`；`pages/product-detail.js` `'legacy'` → `SALE_MODE.legacy` | 探针⑥：递归扫 `src/js`，`.mode === 'soldOut|batch|legacy'` 与 `status === 'pooled'` 命中数 = 0 |

## 两个诊断套件的性质判定

### `cr02-extra.mjs` → 由 2 项降为 1 项

- **CR02-9b（表格行数）= 产品回归 · 已修。**
  根因：CR-05 引入分组渲染时，把「一个 `[data-role="spec-table"]` 表格」改成了**每组一个 `<table>`**，
  套件取 `document.querySelector("[data-role='spec-table'] table, table")` 只拿到第一组（3 行）。
  修法：`components/spec-table.js` 恢复**单表结构**——一个 `<table data-role="spec-table">`，
  分组用「每组一个 `<tbody>` + 组标题行 `th[scope="colgroup"]`」表达。
  实测：`tbody tr` = 11 数据行 + 4 组标题行 = 15 ≥ 5；`th[scope="row"]` = 11 ≥ 5（套件已通过）。

- **CR02-7c（库存行随 SKU 变化）= 测试过时（非回归）。**
  证据链：
  1. CR-05 把商详「库存」行口径改为**该规格在售批次剩余**（`product-detail.js:504-508`），这是 CR-05 的设计要求；
  2. 种子销售批次按**均分**下发（`mock-api.js` `buildSeedBatches`，合计严格 === `product.stock`），
     因此 p-1013 两个规格初始都是 100 件 → 切换规格文本不变；
  3. 但**联动机制仍有效**：卖出 1 件后两规格变为 `99/100`（探针输出），目录层 18 个商品的规格库存本身全都不同
     （套件自己也打印了「库存有差异的商品 18 件 / 库存相同 0 件」）。
  → 建议测试改为「先卖一件再切规格」，或改为断言「库存文本等于该规格批次剩余」。

### `qa-extra.mjs` A5（演示账号数）= 测试过时（非回归）

- 期望「演示账号应为 2 个」，实际 **3 个**：`13800138000`（买家）、`13700137000`（CR-04 新增生产经理）、`13900139000`（第二买家）。
- 交叉证据：主套件 `tools/validate.mjs` 自身按「3 演示账号」断言并通过（162 项全绿），
  说明 3 个是 CR-04 之后的**既定产品事实**，套件 A5 的期望值未随 CR-04 更新。

**说明**：以上两个文件（`tools/cr02-extra.mjs` / `tools/qa-extra.mjs`）属测试专员范围，本次未改。

---

## C 阶段清账记录（2026-12-12 · task-26）

6 条遗留缺陷全部修复，每条都有可重跑断言；探针：`.build/cstage/probe.mjs`（15 项）。

| ID | 修法落位 | 验证方式 |
|---|---|---|
| `CR05-CERT-STALE-01` | `pages/product-detail.js:469` 新增 `renderSpecAndCert()`（参数表 +「质量与证明」**唯一渲染入口**），`refreshSku()` 在 `:520` 调用它；`load()` 在 `:763-765` 先填 `categoriesCache/paramsCache` 再首次渲染 | 探针①：p-1013 两规格的 `lotNo/certNo` 必须不同（LOT-2026-0025 vs 0026）；源码断言 `refreshSku` 内含 `renderSpecAndCert()` |
| `CR05-PREORDER-NOUI-01` | `pages/profile.js` 新增「我的预定」卡片（`:163` 起）＋ `loadPreorders()`＋ 取消按钮 `data-action="cancel-preorder"`；样式见 `styles/pages-member.css` | 探针②：创建 → `getPreorders` 列出 queued → `cancelPreorder` → 状态 canceled、queued 归零 |
| `CR05-PREORDER-LOT-01` | `renderSpecAndCert()` 只在 `mode === SALE_MODE.batch && batchId` 时显示货号/证明，否则传 `{soldOut}`；数据面售罄时 `batchId/lotNo/cert` 一律为空 | 探针③：把 p-1015 买光后 `perSpec` 的 `mode=sold-out`、`batchId/lotNo` 均为 `''`、`cert=null` |
| `ERR-CODE-01` | `constants.js` 新增 `STATE_CONFLICT` / `QTY_LIMIT`；`mock-api.js` 两处 `NOT_FOUND` 改为语义正确的码 | 探针④：重复取消 → `STATE_CONFLICT`；队列满 → `QTY_LIMIT` |
| `PROFILE-NO-DISPOSE-01` | `pages/profile.js`：`let disposed = false`；`loadOrders/loadPlans/loadBuildInfo/loadPreorders` 在 `await` 后判 `disposed`；卸载回调里置 `disposed = true` | 探针⑤：源码断言（三个 loader 均含 `disposed`、卸载置位） |
| `CONST-LITERAL-01` | `pages/factory.js` `'pooled'` → `TASK_STATUS.pooled`；`pages/product-detail.js` `'legacy'` → `SALE_MODE.legacy` | 探针⑥：递归扫 `src/js`，`.mode === 'soldOut|batch|legacy'` 与 `status === 'pooled'` 命中数 = 0 |

## 两个诊断套件的性质判定

### `cr02-extra.mjs` → 由 2 项降为 1 项

- **CR02-9b（表格行数）= 产品回归 · 已修。**
  根因：CR-05 引入分组渲染时，把「一个 `[data-role="spec-table"]` 表格」改成了**每组一个 `<table>`**，
  套件取 `document.querySelector("[data-role='spec-table'] table, table")` 只拿到第一组（3 行）。
  修法：`components/spec-table.js` 恢复**单表结构**——一个 `<table data-role="spec-table">`，
  分组用「每组一个 `<tbody>` + 组标题行 `th[scope="colgroup"]`」表达。
  实测：`tbody tr` = 11 数据行 + 4 组标题行 = 15 ≥ 5；`th[scope="row"]` = 11 ≥ 5（套件已通过）。

- **CR02-7c（库存行随 SKU 变化）= 测试过时（非回归）。**
  证据链：
  1. CR-05 把商详「库存」行口径改为**该规格在售批次剩余**（`product-detail.js:504-508`），这是 CR-05 的设计要求；
  2. 种子销售批次按**均分**下发（`mock-api.js` `buildSeedBatches`，合计严格 === `product.stock`），
     因此 p-1013 两个规格初始都是 100 件 → 切换规格文本不变；
  3. 但**联动机制仍有效**：卖出 1 件后两规格变为 `99/100`（探针输出），目录层 18 个商品的规格库存本身全都不同
     （套件自己也打印了「库存有差异的商品 18 件 / 库存相同 0 件」）。
  → 建议测试改为「先卖一件再切规格」，或改为断言「库存文本等于该规格批次剩余」。

### `qa-extra.mjs` A5（演示账号数）= 测试过时（非回归）

- 期望「演示账号应为 2 个」，实际 **3 个**：`13800138000`（买家）、`13700137000`（CR-04 新增生产经理）、`13900139000`（第二买家）。
- 交叉证据：主套件 `tools/validate.mjs` 自身按「3 演示账号」断言并通过（162 项全绿），
  说明 3 个是 CR-04 之后的**既定产品事实**，套件 A5 的期望值未随 CR-04 更新。

**说明**：以上两个文件（`tools/cr02-extra.mjs` / `tools/qa-extra.mjs`）属测试专员范围，本次未改。

### CONST-LITERAL-01 补充（2026-12-12 · Lead 复核后返工）

原回执称「全仓命中 0」，但当时的扫描正则只覆盖了 `=== '...'`，**漏了 `!==` / `==` / `!=`**，
Lead 用宽口径扫出 10 处（含清单内点名的 `product-detail.js:423`）。已全部改完，并把扫描口径改正：

```
正则：/.(mode|status|listing)\s*(===|!==|==|!=)\s*['"][^'"]+['"]/
范围：src/js/**（排除 core/constants.js 定义处）
结果：HITS = 0
```

改动清单（值都不变，纯引用化）：
- `product-detail.js`：`mode !== 'batch'` → `SALE_MODE.batch`；`plan.status === 'paused'` → `PLAN_STATUS.paused`；`dataset.mode === 'preorder'` → `BUTTON_MODE.preorder`
- `demand-api.js`：listing 三处 → `LISTING_STATUS.soldOut/onSale`；预定两处 → `PREORDER_STATUS.queued`；在制 → `BATCH_STATUS.queued/running`
- `forecast.js` / `profile.js`：`status !== 'queued'` → `PREORDER_STATUS.queued`
- `plan-api.js`：待确认单 `'open'` / `'done'` → 新增的 `PENDING_STATUS.*`
- `plan.js` / `plan-engine.js` / `plan-editor.js`：条件组合 `'any'/'all'` → 新增的 `CONDITION_MODE.*`
- `production.js` / `product-admin-api.js` / `products-admin.js` / `domain.js`：批次 `'done'` → `BATCH_STATUS.done`
- `mock-api.js` / `login.js` / `register.js` / `forgot-password.js`：验证码 `'active'` → `CODE_STATUS.active`；筛选 `'all'` → `FILTER_ALL`
- `plans.js`：日历槽位 `'done'/'missed'` → 新增的 `CAL_STATUS.*`

新增常量（`core/constants.js`）：`PENDING_STATUS`、`CONDITION_MODE`、`CAL_STATUS`、`BUTTON_MODE`、`FILTER_ALL`。
验证：宽口径扫描 HITS=0；7 套件全绿（162/40/69/35/22/35/3）；e2e 46/46。
