# 34 · 需求悬赏单（Demand Bounty）设计

> 用户需求（2026-12-12）：
> 「允许消费者 C 端和企业在采购端提一些需求，挂着需求订单，由企业生产端来认领。他们可以把需求逐渐敲定好之后，由平台确认，把这个悬赏单变成一个真正的商品。然后等这个企业上传新商品的合格证明，平台通过后商品成立。**相当于这个商品不是企业单独上架的，是有 C 端用户的参与和反馈在的。**」

---

## 一、这个功能解决什么

现有流程是：**企业生产 → 上架 → 用户买**（供给侧驱动）。
本功能是：**用户提需求 → 企业认领 → 双方敲定 → 平台确认 → 生成商品 → 证明审核 → 上架**（需求侧驱动）。

**战略意义**：符合"以需求端为导向"的主旨——先有需求，再生产，从源头减少盲目生产与库存积压。

---

## 二、⚠️ 平台的角色：**只审合法性，不审商业**

**用户明确指示（2026-12-12）**：
> 「为了避免平台集中权力，我们平台只做国家法律要求商品的那些规定……平台就是审核生产端上传的文件是否符合国标要求，只审核商品的合法性。只审核这一件事情，避免到时候人家说你在上面出售毒品、涉黄这些违法的灰产的东西。」

### 2.1 平台的权力边界（写死，不许扩张）

| ✅ 平台可以审 | ❌ 平台**不得**审 |
|---|---|
| 商品类目是否合法 | 价格是否合理 |
| 合格证明是否符合国标 | 数量、交期是否划算 |
| 执行标准号是否有效、是否属于该品类 | 双方方案是否"公平" |
| 是否命中违禁类目/违禁词 | 该不该做这笔生意 |
| 证明是否过期、机构是否具备资质 | 企业的商业能力 |

**原则**：平台**不做交易的裁判，只做合法性的守门人**。双方敲定即成交，平台不得以"不合理"为由阻挠。

### 2.2 角色定义

新增角色 **`admin`（平台合规审核）**——**不是"运营"，没有运营权**：
- 演示账号：`13700137000 / Sxg12345`
- 页面：`#/compliance`（**合规审核台**，不叫"工作台"）
- 唯一权限：**对 `pending-cert` 商品做"合法 / 不合法"的判定**
- **不得**修改商品内容、不得改价、不得代下单、不得干预协商

### 2.3 系统自动检查（防灰产的第一道闸）

在人审之前，系统先跑一遍**机器可判的合法性检查**：

```js
// 1) 违禁类目黑名单（示例，可扩展）
FORBIDDEN_CATEGORIES = [毒品/违禁药品/涉黄/赌博/仿真枪/管制刀具/野生动物制品/假证件/发票]

// 2) 违禁关键词（商品名+描述，命中即拦截）
FORBIDDEN_KEYWORDS = [...]

// 3) 证明完整性（必须能回答"按哪个国标检的"）
必填：standardCode（执行标准号，如 GB/T 1354、GB 4806.1）
必填：检测机构、证明编号、有效期至、文件名
```

**机器能判的机器判**（类目/关键词/字段完整性/有效期），**机器判不了的才交人**（证明是否真实对应这个商品）。这样人审的工作量最小，也最难被滥用权力。

---

## 三、状态机（核心 · 已按"平台只审合法性"修订）

```
                    ┌──────────────┐
   用户/企业提需求 → │    open      │  待认领（挂在需求广场）
                    └──────┬───────┘
                           │ 企业认领
                    ┌──────▼───────┐
                    │   claimed    │  已认领，等提案
                    └──────┬───────┘
                           │ 企业提交方案
                    ┌──────▼───────┐
                    │ negotiating  │  协商中（可多轮：接受 / 拒绝 / 还价）
                    └──────┬───────┘
                           │ 需求方接受方案
                    ┌──────▼───────┐
                    │   agreed     │  双方敲定 → **立即生成商品**（平台不参与商业确认）
                    └──────┬───────┘
                           │ 系统自动生成商品
                    ┌──────▼───────┐
                    │ pending_cert │  等企业上传合格证明（含执行标准号）
                    └──────┬───────┘
                           │ ①系统合法性检查 ②平台合规审核
              ┌────────────┴────────────┐
      通过 ↓                            ↓ 不合法
    ┌──────────┐                  ┌──────────┐
    │  listed  │ 商品上架          │ rejected │ 附驳回理由
    └──────────┘                  └──────────┘

    任意阶段可 → canceled（发起方取消）
    open / claimed 超期 → expired
```

### 与上一版的关键差异

| 项 | 上一版（错） | 本版（对） |
|---|---|---|
| 平台确认商业方案 | `agreed` → 平台确认 → `confirmed` | **删除**。`agreed` 直接生成商品 |
| 平台权力 | 确认方案 + 审证明 | **只审商品合法性** |
| 谁决定成交 | 平台 | **双方自己** |

**状态常量**：
```js
DEMAND_STATUS = {
  open: 'open', claimed: 'claimed', negotiating: 'negotiating',
  agreed: 'agreed', pendingCert: 'pending-cert',
  listed: 'listed', rejected: 'rejected', canceled: 'canceled', expired: 'expired',
}
```

> 注：`pending-cert` 同时是**悬赏单状态**与**商品上架状态**——因为它们指向同一件事（等证明）。
> 商品侧复用 CR-05 的 `LISTING_STATUS`，悬赏单侧用自己的 `DEMAND_STATUS`，两者在生成商品后**联动**。

---

## 四、数据模型

### 4.1 悬赏单 `sxg:demands`（全局列表）
```js
{
  id: 'DM202612120001',
  requesterId, requesterType: 'consumer' | 'enterprise',
  title, description,
  categoryId, categoryName,
  targetQty, targetUnit,                // 期望数量与单位
  targetPriceCents,                     // 期望单价（分）上限
  deliveryDeadline,                     // 期望交付日期
  region,                               // 期望地区（可选）
  status,
  createdAt, updatedAt, expiresAt,
  claim: { supplierId, supplierName, claimedAt } | null,
  proposals: [                          // 提案（多轮）
    { id, by: 'supplier'|'requester', qty, unit, priceCents, leadDays,
      note, createdAt, accepted: boolean }
  ],
  agreedProposalId: string | null,
  platformDecision: { by, at, action:'confirm'|'reject', note } | null,
  productId: string | null,             // 生成商品后的关联
  timeline: [{ at, by, action, note }]  // 全过程留痕（审计用）
}
```

### 4.2 商品侧扩展（`sxg:products[]`）
新增字段：
```js
origin: 'demand',      // 来源：demand=需求驱动 / supply=企业自营
demandId: 'DM...',     // 关联悬赏单
status: 'pending-cert' | 'on-sale' | ...   // 复用既有上架状态机
```

---

## 五、界面落点（网页端）

| 页面 | 谁用 | 内容 |
|---|---|---|
| `#/demands` 需求广场 | 所有人（只读） | 可认领的悬赏单列表（open 状态），支持分类/搜索 |
| `#/demand-new` 发布需求 | C 端购物者 / B 端采购侧 | 表单：标题、描述、分类、数量、期望单价、交付期 |
| `#/demand-detail` 需求详情 | 发起方 / 认领方 / 平台 | 需求内容、提案列表、**操作区按角色与状态变化** |
| `#/my-demands` 我的需求 | 发起方 | 自己发的悬赏单列表 |
| `#/platform` 平台工作台 | **admin** | 待确认的 `agreed` 单、待审核证明的 `pending-cert` 商品 |
| `#/factory` 生产端 | 供货企业 | 新增「可认领的需求」区块 |

### 各角色的操作矩阵

| 状态 | 发起方 | 认领企业 | 平台（合规审核） |
|---|---|---|---|
| `open` | 取消 | **认领** | — |
| `claimed` | 取消 | **提交方案** | — |
| `negotiating` | **接受 / 还价 / 拒绝** | 改方案 | — |
| `agreed` | — | 上传证明材料 | —（**不参与**） |
| `pending-cert` | 看进度 | 上传/更换证明 | **只判合法/不合法** |
| `listed` | 去下单 | 查看销量 | — |

**平台在 `agreed` 阶段没有任何操作权**——双方敲定即生成商品。平台的唯一动作发生在 `pending-cert`，且**只能给出"通过 / 不通过（附理由）"**，不能改商品、不能议价。

---

### 5.1 合规审核的具体判据（人审只审这一件事）

审核台每一项都对应一个**可核验的问题**：

| 检查项 | 判定问题 | 谁判 |
|---|---|---|
| 类目合法性 | 该商品类目是否在违禁类目黑名单里 | 系统（自动拦） |
| 关键词 | 商品名/描述是否命中违禁词 | 系统（自动拦） |
| 证明完整性 | 检测机构 / 证明编号 / 有效期 / 文件名 / **执行标准号** 是否齐全 | 系统（自动拦） |
| 证明有效性 | 有效期是否已过 | 系统（自动拦） |
| **标准适配性** | 该执行标准号**是否属于该品类**的国标（如食品用 GB 2760/GB 7718） | **人审** |
| **证明与本商品对应** | 证明上写的品名/规格是否就是这个商品 | **人审** |

**人审只回答两件事**：①这个标准号适不适用这个品类 ②这份证明是不是这个商品的。
其余全部机器判——**把人的裁量权压到最小**。

---

## 六、与既有能力的复用

| 需要的能力 | 复用 |
|---|---|
| 商品模型 | 现有 `sxg:products`（只加 `origin`/`demandId`） |
| 批次与合格证明 | **CR-05 全套**：`validateLotNo`、`normalizeCert`、`certCompleteError`、`certIsExpired` |
| 上架状态机 | `deriveBatchListing` / `withBatchListing` |
| 通知 | 复用 `timeline` 留痕；页面内提示 |

**关键**：生成商品时**必须走现有商品创建路径**，不要另造一套，否则批次/证明链路会分裂。

---

## 七、验收标准（我会用 e2e + 截图逐条验）

1. **完整正向流程**：C 端发需求 → 企业认领 → 提方案 → 需求方接受 → 平台确认 → 生成商品（`pending-cert`）→ 企业上证明 → 平台审核 → 商品 `on-sale`
2. **商品带来源标记**：列表/商详能看到「需求驱动」标识与发起方信息
3. **非法状态流转被拒**：如未认领就提方案、未 `agreed` 就确认、非平台角色做确认
4. **权限隔离**：发起方不能替企业提方案；企业不能自己确认；平台不能改价
5. **取消与超期**：任意阶段发起方取消 → `canceled`；超期 → `expired`
6. **留痕完整**：`timeline` 记录每一步（谁、何时、做了什么）
7. **证明缺失时不能上架**：`pending-cert` 状态下商品不可售
8. **e2e**：新增场景覆盖上述流程，且**红→绿验证**（故意破坏能变红）

---

## 八、实施分期（避免一次做太大）

| 期 | 内容 | 产出 |
|---|---|---|
| **D1** | 数据模型 + 状态机 + 悬赏单 CRUD + 认领 | 能发、能列表、能认领 |
| **D2** | 提案与协商（多轮）+ 平台确认 | 双方能敲定 |
| **D3** | 生成商品 → 接入 CR-05 待证明 → 平台审核 → 上架 | 闭环 |
| **D4** | UI 打磨 + e2e 场景 + 截图验收 | 可交付 |

---

## 九、留给用户确认的两点

> 第 1 点（"平台"角色）已由用户裁定：**只审合法性，不审商业**，见 §二。

1. **协商深度**：只做「提案 → 接受 / 拒绝」够不够？还是需要**需求方还价**（需求方提一个价，企业再确认）？
   - A. 两方单向：企业提案 → 需求方接受/拒绝（最简）
   - B. 支持还价：需求方可以提一个反向方案，企业接受/拒绝（更像真实谈判）
2. **悬赏单可见性**：
   - A. **公开抢单**：所有供货企业都能在「需求广场」看到并认领
   - B. 定向邀请：发起时指定企业（更私密，但少了撮合价值）

---

## 十、用户裁定（2026-12-12 · 覆盖 §九 的待确认项）

| # | 问题 | 裁定 |
|---|---|---|
| 1 | 「平台」角色 | **只审合法性**（见 §二），不做商业确认 |
| 2 | 悬赏单可见性 | **公开抢单** —— 所有供货企业都能在「需求广场」看到 `open` 状态的悬赏单并认领 |
| 3 | 协商深度 | **还价待议** → 本期**只做「企业提案 → 需求方接受 / 拒绝」**，不做反向还价 |

### 10.1 由裁定推出的实现边界

- **不做**：需求方还价（反向提案）
- **不做**：定向邀请（一律公开）
- **做**：企业对 `open` 悬赏单**认领** → 提交**一个或多个方案** → 需求方**接受或拒绝**
- 被拒后：企业可**重新提案**（同一认领人），需求方可继续拒绝

### 10.2 ⚠️ 命名冲突提醒（重要）

仓库里**已有** `src/js/api/demand-api.js`（P0 周期需求历史 / P2 计划展开 / P3 预测），**与本功能无关**。

本功能统一用 **`bounty`** 命名，避免混淆：
- `src/js/core/demand-bounty.js` —— 状态常量 + 状态机纯函数
- `src/js/api/bounty-api.js` —— CRUD / 认领 / 提案
- 存储键 `sxg:demands`

### 10.3 D1 范围（本轮只做这个）

| 做 | 不做（留给 D2/D3） |
|---|---|
| 数据模型 + 状态常量 + 状态机校验 | 提案与协商 |
| 发布悬赏单（C 端购物者 / B 端采购侧） | 生成商品 |
| 需求广场列表（公开，仅 open） | 平台合规审核 |
| 需求详情页 | 上架联动 |
| **认领**（B 端供货侧） | 通知推送 |
| 我的需求（发起方） | — |
| 取消（发起方） | — |

---

## D1 实现记录（需求悬赏单：发布 + 公开抢单认领）

落库时间：2026-12-12。**本轮只做「发布 / 认领 / 取消 / 查看」**；提案协商（D2）、生成商品与平台审核（D3）不在本轮。

### D1.1 命名与存储

| 项 | 取值 |
|---|---|
| 领域模块 | `src/js/core/demand-bounty.js`（状态机 / 权限 / 校验，纯函数） |
| 数据服务 | `src/js/api/bounty-api.js` |
| 存储键 | `sxg:demands`（`STORAGE_KEYS.demands`） |
| 与 P0 的关系 | **无关**：`src/js/api/demand-api.js` + `sxg:demand:history` 属需求预测，本轮未改也未引用（探针⑥有隔离断言） |

### D1.2 状态机（纯函数）

`DEMAND_STATUS` 九个状态（D1 只用 open / claimed / canceled / expired），`DEMAND_TRANSITIONS` 用邻接表表达：

```
open       → claimed / canceled / expired
claimed    → canceled / expired / negotiating      （negotiating 起为 D2 预留）
negotiating→ agreed / rejected / canceled
agreed     → pending-cert / canceled
pending-cert → listed / rejected
其余为终态
```

- `canTransition(from, to)` → boolean
- `assertTransition(from, to)` → `null` 或 `{ code:'DEMAND_BAD_TRANSITION'|'DEMAND_BAD_FROM', message }`
- 页面与 api **一律通过这两个函数判断**，不写 `if (status === 'open')` 这类字面量

### D1.3 权限矩阵（4 主体 × 4 动作）

主体由 `subjectOf(user)` 推导（兼容既有角色：`role==='factory'` → 供货侧；`accountType:'business'` + `businessSide` 为将来采购账号预留）：

| 动作 | consumer | procure | supply | platform | guest |
|---|---|---|---|---|---|
| 发布 publish | ✅ | ✅ | ❌ 供货企业不发布 | ❌ | ❌ 需登录 |
| 认领 claim | ❌ | ❌ | ✅（**且不能是发起方**） | ❌ | ❌ |
| 取消 cancel | ✅ 仅发起方 | ✅ 仅发起方 | ✅ 仅发起方 | ❌ | ❌ |
| 查看 view | ✅ | ✅ | ✅ | ✅ | ✅ |

统一入口 `canAct(subject, action, demand, userId)` → `{ok}` 或 `{ok:false, code, message}`；
「不能认领自己发的」返回 `DEMAND_SELF_CLAIM`。

### D1.4 校验（`validateDraft`，纯函数）

标题 2–40 字、数量 ≥1 整数、期望单价 >0（整数分）、分类必须在现有分类内、单位白名单（件/箱/斤/kg/盒/袋）、交付期若填必须为未来日期、地区 ≤20 字。

### D1.5 过期

`isExpired()` / `effectiveStatus()`：`open|claimed` 且 `expiresAt < now` → 展示为 `expired`、不可认领；
`bountyApi.sweepExpired()` 负责把过期单**落库**为 `expired`（幂等，只在状态变化时写）。默认有效期 30 天（`DEMAND_LIMITS.ttlDays`）。

### D1.6 页面与路由

| 路由 | 页面文件 | 说明 |
|---|---|---|
| `#/demands` | `pages/demands.js` | 需求广场（公开，open/expired；供货侧显示「认领」） |
| `#/demand-new` | `pages/demand-new.js` | 发布表单（分类复用 `api.getCategories()`） |
| `#/demand/:id` | `pages/demand-detail.js` | 详情 + 时间线 + 按角色/状态显示操作 |
| `#/my-demands` | `pages/my-demands.js` | 我的需求（各状态）+ 取消 |

注册走既有两处：`core/constants.js` 的 `ROUTE_TABLE`（4 条）+ `src/js/main.js` 的 `PAGE_LOADERS`（4 条）；
`PROTECTED_ROUTES` 增加 `demandNew` / `myDemands`。样式：`src/styles/pages-demands.css`（全部用既有 CSS 变量）。
导航入口：个人中心新增「需求悬赏单」卡片（发布需求 / 我的需求 / 需求广场）。

### D1.7 探针

`.build/d1-probe/probe.mjs`（16 项）：状态机合法/非法、4×4 权限矩阵、`subjectOf` 推导、六条校验、发布→广场→认领→取消端到端、`DEMAND_SELF_CLAIM`、过期展示与 `sweepExpired` 落库、`sxg:demands` 与 `sxg:demand:history` 隔离。

### D1.8 已知影响

- `tools/validate.mjs` 有两条**硬编码路由数量/受保护清单**的断言需要同步（`ROUTE_TABLE.length` 17 → 21；受保护清单加 `demandNew`/`myDemands`）。属测试过时，已交 Lead 派测试专员更新。
- e2e 新增场景（广场渲染 / 发布流程 / 认领流程）同样由测试专员补。

---

## D2/D3 实现记录（协商提案 + 生成商品与合规审核）

落库时间：2026-12-13。本轮补齐 **D2（多家竞争 / 提案协商）** 与 **D3（生成商品 / 平台合规审核 / 上架）**。

### D2/D3.1 数据模型迁移（旧的单对象 claim → claims[]）

用户裁定：**多家企业可同时认领同一张悬赏单**，因此 `demand.claim`（单对象）必须改成 `demand.claims`（数组）：

```js
claims: [{
  id: 'DM...-C1', supplierId, supplierName, claimedAt,
  proposals: [{ id, at, by, priceCents, qty, deliveryDays, note, reason, status }],
  status: 'active' | 'won' | 'lost',
  proposalsUsed: 0,   // 企业侧已用提案次数（上限 3）
  rejectionsUsed: 0,  // 需求方对该 claim 已用拒绝次数（上限 3）
}]
```

- **迁移**：`core/demand-migration.js` 的 `migrateDemand()`（纯函数）在**读取时**把旧 `claim` 转成
  `claims: [ { ...旧对象, proposals: [], status: 'active' } ]`；旧顶层 `proposals`（设计稿遗留）若有内容并入第一条 claim。
- **写回只写新结构**：迁移后 `delete demand.claim / demand.proposals`，任何写操作都只落 `claims`；
  `api/bounty-store.js` 的 `readDemands()` 检测到 `migrated` 立即幂等落库。
- **旧数据不丢**：`supplierId / supplierName / claimedAt` 原样保留，探针断言字段级一致。

### D2/D3.2 两家「3 次机会」与防越界

| 计数 | 存放 | 上限 | 越界拦截 |
|---|---|---|---|
| 企业提案次数 | `claim.proposalsUsed`（= proposals.length 取大） | 3 | `canAct(propose)` → `DEMAND_PROPOSAL_LIMIT` |
| 需求方拒绝次数 | `claim.rejectionsUsed`（= rejected 条数取大） | 3 | `rejectProposal` → `DEMAND_REJECTION_LIMIT` |
| 证明提交机会 | `product.demandReview.attempts`（同步 `demand.certReview.attempts`） | 3（首次 + 打回改 2 次） | `resubmitCert` → `DEMAND_CERT_ATTEMPTS_USED` |

- **唯一入口校验**：`core/demand-bounty.js` 的 `canAct()` 是提案 / 接受拒绝 / 结束协商的唯一闸门；
  计数取 `max(显式字段, 数组条数)`，所以旧数据 / 手改库都不会「把机会算多了」。
- 同一 claim **同时只能有 1 个 pending**（`DEMAND_PENDING_PROPOSAL`）；需求方 3 次拒绝用完后
  **不自动落选**，只能「接受」或由需求方点「结束协商」置为 `lost`。

### D2/D3.3 多家竞争与页面

- 广场：`open / claimed / negotiating / expired` 都可见（被认领后其他企业仍可认领）；
  认领上限只用防御性 `claimsMax=20`（费米估算：均值 2.48 ± 1.11 家/单）。
- 需求详情 `#/demand/:id`：
  - 供货企业：认领 → 提交方案（可用次数「已用 2/3」）→ 我的提案历史（含被拒原因位置）；
  - 需求方：**所有企业提案**按「价格 → 交付期」排序，每条有接受 / 拒绝（+ 可选拒绝原因）、结束该企业协商；
    UI 最多展示 **6 家**（≈均值 + 1σ），超出折叠「还有 N 家」；
  - **0 投标空态**：原因（单价偏低 / 交付期太紧 / 品类冷门）+ 建议（调价 / 延长挂单期 / 检查品类数量）+
    「修改需求」（`updateBounty` 只在**还没人提交方案**时开放，可改价 / 交期 / 延长挂单期）。
- 我的需求 `#/my-demands`：状态 + 「有 N 家企业提案」+ 挂单超 2/3 有效期仍 0 投标时给「暂无企业响应，建议调整」。

### D2/D3.4 生成商品与合规审核（D3）

- `agreed` 后中标企业填：标题 / 分类 / 售价 / **执行标准号** / 批次（货号·生产日期·证明签发日·有效期·检测机构·证明编号·证明文件名·检测结论）。
  检测机构用既有 `components/institution-picker.js`（47 家可搜索下拉）。
- 商品走**现有创建路径** `mock-api.createProduct` 写入 `sxg:products`，新增字段：
  `origin:'demand' / demandId / sellerType:'enterprise' / status:'pending-cert' / standardCode / lot / cert / demandReview`，
  不改既有商品 schema。
- `pending-cert` 期间**不可售**：`mock-api` 的 `currentProducts()` / `getHomeData()` 过滤掉，
  `addToCart` / `createPreorder` 直接拒绝（`STATE_CONFLICT`），库存为 0。
- 审核（`#/products-admin` 新增「需求商品 · 合规审核」区，**不新增路由、不新增登录账号**）：
  - 系统自动检查：违禁类目 / 违禁词 / 执行标准号是否填写 / 批次货号 / 证明完整性（复用 `certCompleteError`）/ 证明有效期（复用 `certIsExpired`）；
  - 人工只审两件事：①执行标准号是否适用该品类 ②证明是否对应本商品（两个勾选，缺一不可通过）；
  - 通过 → 商品 `status='listed'`、库存 = 成交数量、悬赏单 `listed`（上架可售）；
  - 不通过 → 打回（附理由）；企业共 **3 次提交机会**（首次 + 改 2 次），第 3 次仍不过 → 商品 `rejected`、悬赏单 `rejected`。
- **admin 角色**：演示环境只有 `shopper` / `factory`，用户裁定**生产经理兼任平台审核**；
  页面上固定标注「演示环境：审核由生产经理兼任（不另设平台账号）」（`DEMO_REVIEWER_NOTE`）。
  权限判定 `isReviewer(user)`：`role==='factory' || role==='platform' || accountType==='platform'`。

### D2/D3.5 状态机补充

```
claimed      → negotiating（首次提案） / canceled / expired
negotiating  → agreed（接受某方案） / rejected / canceled / expired
agreed       → pending-cert（生成商品）
pending-cert → listed（审核通过） / rejected（3 次仍不合法）
任意未终态   → canceled / expired
```

`canTransition()` 覆盖上述全部流转；非法流转（如 `open → listed`、`claimed → agreed`）返回
`DEMAND_BAD_TRANSITION` / `DEMAND_BAD_FROM`。

### D2/D3.6 模块拆分（单文件 ≤600 行）

| 文件 | 职责 |
|---|---|
| `core/demand-constants.js` | 状态 / 认领 / 提案 / 商品审核状态、上限、允许流转、审核身份说明 |
| `core/demand-bounty.js` | 对外唯一入口（`export *` 转发常量/迁移/校验）+ 状态机 + 权限矩阵 + 过期与响应提示 |
| `core/demand-migration.js` | `claim → claims[]` 迁移（纯函数） |
| `core/demand-validation.js` | 草稿 / 提案校验 + 提案排序 + 有效期 |
| `core/demand-compliance.js` | 违禁类目/词、证明完整性/有效期、商品草稿校验、审核结论判定 |
| `api/bounty-store.js` | `sxg:demands` 读写 + 读取时迁移 |
| `api/bounty-api.js` | 发布 / 广场 / 我的 / 详情 / 取消 / 修改 / 过期清理（聚合入口） |
| `api/bounty-claim-api.js` | 认领 / 提案 / 接受 / 拒绝 / 结束协商 |
| `api/bounty-views.js` | 视图构造（按角色控制可见性） |
| `api/bounty-product-api.js` | 生成商品 / 重提证明 / 审核队列 / 审核判定 |
| `api/bounty-product-record.js` | 需求商品记录构造 + 商品视图（含自动检查结果） |
| `pages/demand-detail.js` + `components/demand-proposals.js` + `components/demand-product-panel.js` | 详情页：提案列表 / 商品表单 / 审核留痕 |
| `components/demand-compliance.js` | 商品管理页内的合规审核台 |

### D2/D3.7 验证证据

- `.build/d23-probe/probe.mjs`（24 项，Node 纯逻辑 + api 端到端）：迁移 / 多家竞争 / 3 次上限 / pending 唯一 /
  接受与落选 / agreed 后禁认领 / 生成商品不可售 / 审核通过上架 / 打回 3 次作废 / 非法流转 / 权限 / 校验 / 提醒。
- `.build/d23-probe/ui-check.mjs`（真实 Chrome + CDP，7 个场景 + 截图 `.build/d23-probe/shots/`）：
  需求方提案列表与排序、供货企业视角、真实点击接受、真实填表（含检测机构下拉）生成商品、
  审核台真实点击通过、0 投标空态、拒绝链路与被拒原因回显。
- 7 套件全绿：validate 163 / plan-check 40 / production-check 69 / cr05-check 35 / flow-sim 22 / crosscut 35 / privacy 3 = **367 项**（2026-12-13 前口径；交付门修复后默认回归 **369** = 368 + 1 门项，门未过时 **368**）。
- e2e：**55/56 场景通过**。唯一失败 `demand-claim` 是**测试固化了旧结构**：
  `tools/e2e-render.mjs:708` 仍读 `stored.claim.supplierId`；按用户裁定「写回时只写新结构」，
  该字段已不存在，应改为 `stored.claims[0].supplierId`（测试侧一改即绿；按纪律本轮未改 `tools/**`）。

### D2/D3.8 已知遗留

- `tools/e2e-render.mjs` 的 `demand-claim` 断言需同步到新结构（见上）。
- `.build/d1-probe/probe.mjs` 是 D1 时期的旧契约（单 claim / 顶层 proposals），已由 `.build/d23-probe/probe.mjs` 取代。
