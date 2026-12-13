# CR-05 · 规格参数结构化 + 批次质量证明 + 售罄转预定（决策记录 / 工作包规格）

- 状态：**已获用户裁定**（2026-12-11），本文是实现依据
- 上位文档：`docs/10-factory-design.md`（生产端）、`docs/09-plan-design.md`（定期购）
- 项目约束：**纯前端、无后端、数据存 localStorage（约 5MB）** → 附件不存二进制内容

---

## 一、用户的四条裁定（原话依据）

| # | 问题 | 裁定 |
|---|---|---|
| 1 | B 端身份 | **复用「生产经理」角色，单开一个「商品管理」页** |
| 2 | 销售批次 vs 生产批次 | **合一**：生产完工入库即生成带证明的销售批次 |
| 3 | 合格证明留存 | **只存结构化信息 + 文件名**（编号/发证机构/签发日期/有效期/检测结论/附件名） |
| 4 | 售罄之后 | **商品保留 + 显示「本批次已售罄」**；「立即购买」改为**「预定」**，预定可与定期购计划联动，实现**同一规格跨批次连续采购** |

## 二、Lead 补充的默认口径（用户未明说，按最合理方式定，如不同意再改）

| 项 | 默认 | 理由 |
|---|---|---|
| 批次可售量 | = 该批次**完工入库的良品数**（货量由生产派生，不手填） | 「合一」的直接推论；避免两处口径打架 |
| 批次货号 | B 端**手填**（唯一性校验：同 productId+specId 下不得重复） | 用户明确要「新的批次货号」 |
| 未录证明的批次 | 状态 `pending-cert`，**不可售、不上架** | 用户要求"每批次都要有一份有效证明" |
| 预定价格 | **按批次上架时价成交，不锁价** | 预定的本质是排队，不是锁价合约；锁价需另做合约模型 |
| 预定履约顺序 | **先到先得（FIFO）**，受该批次可售量约束 | 最简单且符合直觉 |
| 预定可取消 | 允许，取消后释放排队位 | — |
| 定期购计划与批次 | 计划**不绑定批次**；条件命中时若无在售批次 → 生成**预订单**（不报错） | 这正是用户要的"跨批次连续采购" |
| 国标/质量标准 | 产品级（一次录入、可编辑）；**证明是批次级**（每批不同） | 用户明确区分"参考执行标准"与"批次证明" |

## 三、数据模型

### 3.1 产品（`sxg:products[]`）新增
```js
params: [                      // 结构化规格参数，替代固定 7 行
  { group: '基础参数', label: '品牌',   value: '十月稻田', filterable: true,  key: 'brand' },
  { group: '基础参数', label: '产地',   value: '黑龙江五常', filterable: true, key: 'origin' },
  { group: '规格参数', label: '净含量', value: '5kg' },
  { group: '执行标准', label: '国家标准', value: 'GB/T 19266-2008' },
  { group: '执行标准', label: '质量等级', value: '一级' },
],
standards: {
  national: 'GB/T 19266-2008',     // 参考执行的国标
  quality: '一级（GB/T 19266）',    // 质量标准
  extra: '',                        // 可选的行业/企业标准
},
```

### 3.2 销售批次 = 生产批次（`sxg:factory:batches[]`）新增
```js
lotNo: 'LOT-20261211-001',        // 批次货号（B 端手填，唯一）
sellableQty: 120,                 // = 完工入库良品数（派生，不可手改）
soldQty: 0,                       // 已售累计
listing: 'pending-cert',          // pending-cert | on-sale | sold-out
cert: {                           // 合格证明（批次级，每批一份）
  certNo: 'Q20261211-001',
  issuer: '黑龙江省粮食质量监督检验站',
  issuedAt: 1791000000000,
  validUntil: 1822536000000,
  conclusion: '合格',
  fileName: '批次合格证明-LOT-20261211-001.pdf',   // 只存文件名，不存内容
  uploadedAt: 1791000000000,
},
```

### 3.3 预订单（新键 `sxg:preorders:<userId>`）
```js
{ id, productId, specId, qty, planId: null, createdAt, status: 'queued'|'fulfilled'|'canceled',
  fulfilledOrderId: null, fulfilledBatchId: null }
```

## 四、状态机与关键规则

**批次上架状态机**
```
生产完工入库(done) ──有货号+证明──> on-sale ──soldQty>=sellableQty──> sold-out
                    └─缺货号/证明──> pending-cert ──补录完成──> on-sale
```

**下单规则**
- 有 `on-sale` 批次：按批次扣减 `soldQty`；累计不得超过 `sellableQty`（超卖必须被拒）
- 无 `on-sale` 批次：**不得下普通订单**，只能下**预定**
- 批次售罄自动置 `sold-out`；商品页显示「本批次已售罄」+ 按钮变「预定」

**预定履约**
- 新批次转 `on-sale` 时，按 FIFO 消化该 `productId+specId` 下状态为 `queued` 的预订单；受可售量约束
- 履约生成正式订单，回填 `fulfilledOrderId/fulfilledBatchId`
- 可售量不足时，剩余预订单保持 `queued` 等下一批（这就是"跨批次连续采购"）

**B 端待办（商品管理页）**
- `pending-cert` 批次：「缺批次货号/合格证明，未上架」→ 补录入口
- `sold-out` 商品：「本批次已售罄，合格证明随批次失效，请提交**新批次合格证明 + 新批次货号 + 新批次货量**」
  - 实现上：新批次来自**新的生产批次完工入库**，货量自动派生；货号与证明在补录时录入

## 五、UI 落点

| 端 | 位置 | 内容 |
|---|---|---|
| B 端（生产经理） | 新页 `#/products-admin`（商品管理） | ①商品资料：规格参数（分组可增删行）+ 国标 + 质量标准 ②批次与证明：货号/证明录入、上架状态、待办 |
| 买家 | 商详「规格参数」Tab | 升级为分组表格：基础参数 / 规格参数 / 执行标准 / 质量与证明（当前批次货号+证明摘要） |
| 买家 | 商详主按钮 | 有在售批次 →「立即购买」；无 →「**预定**」（弹层：数量 + 是否绑定到定期购计划） |
| 买家 | 分类页 / 搜索页 | 用 `params.filterable` 的字段生成筛选 facets，状态进 URL |
| 买家 | 定期购 | 计划条件命中但无在售批次 → 生成预订单，方案说明在计划执行记录里可见 |

## 六、验收标准（供测试专员）

1. **数据模型**：`params` 分组渲染正确；旧商品无 `params` 时回退到原 7 行（向后兼容）
2. **证明生命周期**：未录证明 → `pending-cert` 不可售；录入后 `on-sale`；售罄 → `sold-out`
3. **超卖防护**：下单/预定合计超过 `sellableQty` 必须被拒
4. **预定履约**：新批次上架后 FIFO 履约；可售量不足时剩余保持 queued
5. **跨批次连续采购**：同一规格连续两批次上架，预订单被连续履约（这是核心卖点，必须单独断言）
6. **不锁价**：预定按上架时价成交
7. **筛选**：`params.filterable` 字段出现在 facets，且 URL 可回放
8. **向后兼容**：老数据（无 params/cert/listing）不炸，按"无在售批次"处理
9. **PII 与容量**：证明只存文件名，localStorage 不得出现二进制/base64

---

## 七、实现记录（第一步：数据模型 + B 端商品管理 + 上架状态机）

落库时间：2026-12-11。本文 §三 §四 的 B 端部分已实现；买家侧（§五 的商详分组、预定按钮、筛选 facets、预定履约）**尚未实现**，属第二 / 三步。

### 7.1 实际字段

**商品（`sxg:products[]`）**——`params` 与 `standards` 均按 §3.1 落地：

```js
params: [{ group, label, value, filterable?, key? }]   // 规范化函数：domain.normalizeProductParams
standards: { national, quality, extra }                // 三项都允许为空串（空 = 未标注）
```

**批次（`sxg:factory:batches[]`）**——按 §3.2 新增：

```js
lotNo: string          // 批次货号，B 端手填，同 productId+specId 下唯一（归一后比较，忽略大小写）
sellableQty: number    // 派生 = 完工入库良品数（restockedQty，回退 goodQty），不可手改
soldQty: number        // 已售累计，默认 0
listing: 'pending-cert' | 'on-sale' | 'sold-out' | null   // null = 未完工入库
cert: {                // 批次级合格证明，只有结构化信息 + 文件名
  certNo, issuer, issuedAt, validUntil, conclusion, fileName, uploadedAt
}
```

`cert` 的 7 个键是**白名单**（`domain.normalizeCert` 只产出这 7 个字段）；`fileName` 只保留 basename，
出现 `data:` / `;base64,` 或非 `pdf/jpg/jpeg/png/webp` 扩展名一律拒绝（`CERT_REQUIRED`）。

### 7.2 状态机的唯一口径

| 环节 | 实现位置 |
|---|---|
| 派生规则（sellableQty / soldQty / listing） | `src/js/core/domain.js:661` `deriveBatchListing()` |
| 把派生字段并回批次（只补派生字段，不动人工字段） | `src/js/core/domain.js:694` `withBatchListing()` |
| **完工入库时立刻派生**（两条完工路径共用） | `src/js/api/production-api.js:658`（`completeBatch` 的 `updated` 由 `withBatchListing` 包一层） |
| 读库归一（老批次补派生字段并落库） | `src/js/api/product-admin-api.js:84` `readBatchesNormalized()` |
| 货号唯一性 | `src/js/core/domain.js:711` `findLotDuplicate()`（api 层在保存与上架各校验一次） |
| 证明完整性 / 过期 | `src/js/core/domain.js:627` `certCompleteError()` / `:640` `certIsExpired()` |
| 上架确认 | `src/js/api/product-admin-api.js:362` `publishBatch()` |
| 售出扣量 + 售罄 | `src/js/api/product-admin-api.js:406` `recordBatchSale()`（第二步下单扣批次复用同一入口） |

**为什么「两条完工路径」天然一致**：一次性完工与分批报工结批最终都只写
`goodQty` / `defectQty` / `restockedQty`（分批是先累积到 `reports[]` 再在结批时汇总），
派生只依赖这三个值，所以不存在「只有一条路径生效」的分叉。

### 7.3 与 §四 规格的偏差（1 处）

1. **上架是显式动作**：§四 的状态图写作「有货号+证明 → on-sale」，实现改为
   「资料齐全 → 仍 `pending-cert`（徽标显示「待上架」）→ B 端点「上架销售」才 `on-sale`」。
   理由：录完证明就自动开卖容易误上架；显式确认也更符合「上架状态机」的语义。
   `publishBatch` 同时承担全部校验（缺货号 `LOT_REQUIRED` / 重复 `LOT_DUPLICATE` / 缺证明
   `CERT_REQUIRED` / 过期 `CERT_EXPIRED` / 无可售量 `NOTHING_TO_SELL`）。

> 另两处曾在第一步作为「偏差」上报，已于 2026-12-11 按 Lead 判定**修正**，不再是偏差：
> ① **参数行数不再固定 7 行**（见 7.6）；② **路由已归位 `ROUTE_TABLE`**（见 7.4）。

### 7.4 B 端页面

| 项 | 位置 |
|---|---|
| 页面模块 | `src/js/pages/products-admin.js`（`render` :27 / `mount` :287） |
| 样式 | `src/styles/pages-admin.css`（按页面族拆分，未改既有样式文件） |
| 入口（桌面导航 + 移动端图标） | `src/js/components/header.js:115`，仅 `role === 'factory'` 可见 |
| 路由登记 | `core/constants.js` 的 `ROUTE_TABLE`（`path: '/products-admin'`、`requiresAuth: true`、`requiresRole: 'factory'`）+ `main.js` 的 `PAGE_LOADERS` —— **单一注册路径，无第二个路由表** |
| 受保护路由 | 同文件 `PROTECTED_ROUTES` 已加入 `productsAdmin` |
| 文案 | `constants.js` `MESSAGES.productsAdmin` |

页面钩子（供测试）：`[data-role="admin-todos|admin-profile|admin-batches|batch-list|param-rows|todo-list"]`、
`[data-action="pick-product|add-param|remove-param|save-profile|save-lot|save-cert|publish-batch|goto-batch|demo-sale"]`、
`[data-field="param-group|param-label|param-value|param-filterable|standard-national|standard-quality|standard-extra|cert-no|cert-issuer|cert-issued|cert-valid|cert-conclusion|cert-file|lot-no"]`、
批次卡 `article.admin-batch[data-id][data-listing]`。

「模拟售出 1 件」按钮是**演示用**：第二步的买家下单会调同一个 `recordBatchSale`，
本步先用它把「售罄 → 待办里出现新批次提醒」的闭环跑通。

### 7.5 已知待办（下一步，不在本步范围）

- 买家商详的分组参数表（`components/spec-table.js` 已能读结构化 `params` 并按顺序渲染全部行，
  但**尚未渲染分组标题**）；
- 主按钮「预定」+ 预订单模型 `sxg:preorders:<userId>`；
- 分类/搜索的 `params.filterable` facets（数据已就绪，见 7.6）；
- 预定履约 FIFO 与定期购跨批次联动。

### 7.6 参数行数不设上限（2026-12-11 修正）

用户需求原文是「**丰富**规格参数的详细信息」，所以行数由商品真实可描述的字段决定，
`decorateProduct` 也不做任何行数裁剪（有 `params` 就原样保留，没有才回退 7 行）。

| 商品 | 行数 | 分组 | `filterable` key |
|---|---|---|---|
| p-1004 五常大米 | 11 | 基础/规格/执行标准/质量与证明 | `brand` `origin` `packaging` `grade` |
| p-1010 原木抽纸 | 11 | 同上 | `brand` `material` `origin` `packaging` `grade` |
| p-1007 希腊酸奶 | 11 | 同上 | `brand` `flavor` `origin` `storage` `grade` |
| p-1001 智利车厘子 | 11 | 同上 | `brand` `origin` `packaging` `grade` |
| p-1017 护眼台灯 | 12 | 同上 | `brand` `origin` `illuminance` `grade` |
| p-1013 蓝牙耳机 | 11 | 同上 | `brand` `origin` `wearing` `grade` |

- 数据位置：`src/js/api/mock-api.js` 的 `CR05_PROFILES`，由 `withProfiles()` 在种子写入 / 读库时并入商品。
- 跨商品通用的筛选 key：`brand` / `origin` / `grade`（第二轮 facets 直接用这三类做分组，其余按商品自带的领域 key）。
- `key` 在同一商品内**不得重复**（facets 以 key 分组，重复会把两行并成一个筛选值）。
- 老商品（无 `params`）仍回退 `buildProductParams` 的 7 行，**7 行从此只是 fallback 的规格**。

> 该修正会让 `tools/validate.mjs` 的 4 条断言变红（路由计数 2 条 + 参数行数 2 条），
> 交由测试专员（task-16）改成「7 行只是 fallback」的口径；本轮按要求**未改 tools**。

---

## 八、实现记录（第二步：买家侧）

落库时间：2026-12-11。第一步（数据模型 + B 端商品管理 + 上架状态机）见 §七。

### 8.1 种子在售批次（为什么必须有）

「销售批次 = 生产批次」意味着没有完工入库就没有在售批次；而种子目录里一条批次都没有。
若照字面实现「无在售批次 → 只能预定」，**整个商城的立即购买会全部失效**（购物车 / 下单 / 定期购一起崩）。
因此：

| 项 | 做法 |
|---|---|
| 存放位置 | **独立键 `sxg:sale:batches`**（演示数据），与生产端的 `sxg:factory:batches` 分开 —— 避免「批次表为空 / 批次守恒」这类生产端不变量被种子数据污染 |
| 覆盖范围 | 18 个商品 × 每个规格各 1 条（共 36 条），全部 `listing='on-sale'` |
| 可售量 | 把商品库存按规格平均分配（合计 **等于** `product.stock`，展示口径不变） |
| 货号 / 证明 | `LOT-2026-0001…`、`Q-2026-0001…`；发证机构按品类给（粮食质量监督检验站 / 日用消费品检测中心 / 电子信息产品检验中心 …）；只存结构化信息 + 文件名 |
| 生成函数 | `mock-api.js` 的 `buildSeedBatches()`（确定性），种子化时写入 |

### 8.2 老数据兜底（硬要求）

某商品**一条批次记录都没有** → `saleStateOf()` 返回 `mode='legacy'`，可售量退回 `product.stock`，
加购 / 下单完全走改动前的老行为（**不得因为无批次判死**）。生产端清空演示数据后商城仍可用。

### 8.3 可售口径（库存展示的唯一来源）

| 位置 | 字段 | 口径 |
|---|---|---|
| 商品列表 / 商详 | `product.stockAvailable` | 有批次 → 各规格在售批次剩余之和；无批次 → `product.stock` |
| 商详（选中规格） | `product.sale.perSpec[i]` | `{specId, mode, remaining, batchId, lotNo, sellableQty, soldQty, completedAt, cert}` |
| 商详库存提示 / 数量上限 / 加购上限 / 下单校验 | 全部读上面同一份 | 避免「显示有货但买不了」 |

`product.stock` 本身**不改写**（仍是生产口径的库存），展示与购买走 `stockAvailable`。

### 8.4 下单扣批次与超卖

- 下单在 `createOrder` 内按 **FIFO** 分配：`allocateBatchQty()` 取同 `productId+specId` 的
  `on-sale` 批次按 `completedAt`（回退 `createdAt`）升序扣减；
- 分配失败 → `QTY_STOCK`（带 `available`），**不写订单、不动批次**；
- 扣完写回：`soldQty` 累加，达到 `sellableQty` 自动 `sold-out`（`withBatchListing` 派生）；
- 订单行带 `batchIds` 溯源（第三步预定履约 / 售后按批次追溯复用）；
- 无批次（legacy）商品不做扣减，行为与改动前一致。

### 8.5 商详与按钮状态机

| 状态 | 主按钮 | 说明文案 |
|---|---|---|
| 有 `on-sale` 批次 | 「立即购买」（加购 / 结算老流程） | 不显示 |
| 批次售罄 | 「**预定**」 | `本批次已售罄 · 可预定下一次到货` |
| 无在售批次（有批次但都未上架） | 「**预定**」 | `暂无在售批次 · 可预定下一次到货` |
| 无任何批次（legacy） | 「立即购买」 | 不显示 |

「规格参数」Tab 升级为**分组渲染**（`基础参数 → 规格参数 → 执行标准 → 质量与证明`，
钩子 `[data-role="spec-group"]`），并追加「质量与证明」区块（`[data-role="spec-cert"]`）：
显示**当前选中规格的在售批次**货号 + 证明编号 / 发证机构 / 结论 / 有效期 / 文件名；售罄后自动换成提示文案。

### 8.6 预定（本轮只排队，不履约）

- 键：`sxg:preorders:<userId>`；结构照 §3.3：`{id, productId, specId, qty, planId, createdAt, status, fulfilledOrderId, fulfilledBatchId}`
  外加展示快照 `productSnapshot`（标题 / 规格 / 下单时单价，不参与结算 —— 不锁价）。
- `planId` 可选：必须属于当前账号的定期购计划，否则报错；第三步的跨批次联动直接用它。
- 接口：`createPreorder()` / `getPreorders()` / `cancelPreorder()`；状态 `queued → fulfilled / canceled`。

### 8.7 参数筛选 facets

- 数据：`params[].filterable === true` 且带 `key` 的行，按 key 跨商品聚合（label 取首个出现的行标签）。
- 筛选：维度间「与」、维度内「或」；**没有 params（或没有 filterable 字段）的商品放行**，不被误筛。
- URL：`pf_<key>=v1,v2`（`filterValueToQuery` / `filterValueFromQuery` 互逆）；chip 键 `param:<key>:<value>`。
- UI：分类页 / 搜索页顶部「参数筛选」chip 条（`[data-role="param-facets"]`，`data-action="toggle-param"`），可多选。

### 8.8 与规格的偏差

1. **种子批次不放生产端批次表**：见 8.1（放 `sxg:sale:batches`），代价是生产端看不到这 36 条演示批次；
   真实批次仍走生产端完工入库 → `sxg:factory:batches`，买家侧把两个域合并后统一判定可售。
2. **预定不锁价**：`productSnapshot.unitPriceCents` 只用于列表展示，结算按履约时上架价（第三步实现）。
3. 分类页的筛选面板（`filter-panel.js`）本轮未加参数分组（该组件不在本步写入范围），
   参数筛选以独立 chip 条呈现，二者互不冲突。

### 8.9 修复记录（CR05-SALEMODE-CONST-01 / PERSPEC-QTY-01）

**① 售罄文案永远不生效（用户可见）**

- 现象：某规格批次买光后，商详提示显示「暂无在售批次 · 可预定下一次到货」，
  而需求要求的是「本批次已售罄 · 可预定下一次到货」。
- 根因：`core/domain.js` 的 `SALE_MODE.soldOut` 值是 **`'sold-out'`**（带横线），
  而 `pages/product-detail.js` 有三处用**字面量 `'soldOut'`**（驼峰）比较 mode：
  提示文案、预定弹层提示、「质量与证明」区块的 soldOut 标记。`'soldOut' !== 'sold-out'` 恒为 false。
- 修法：三处统一引用 **`SALE_MODE.soldOut`**（从 `core/domain.js` import），
  页面不再出现任何 mode 字面量比较；并加静态自查断言（全仓 `src/js` 不得出现 `.mode === 'soldOut'`）。
- 验证：测试专员的复现探针 `.qa-cr05-verify/probe-soldout-copy.mjs` 由 exit 1 转为 **exit 0**，
  页面实测 `hint = 本批次已售罄 · 可预定下一次到货`。

**② `sale.perSpec[].sellableQty / soldQty` 恒 0（PERSPEC-QTY-01）**

- 根因：`saleStateOf()` 没把 `sellableQty` / `soldQty` 透传出来，`withSale()` 只能填 0。
- 修法：`saleStateOf()` 三个分支都返回真实值（legacy 分支为 0 —— 没有批次时本来就没有"本期应售"；
  batch 分支取被选中批次的值；sold-out 分支按同规格批次汇总），`withSale()` 不再用「有 batch 才填」的守卫。
- 影响面：页面当前不读这两个字段，行为不变；将来显示「该规格本期剩余」可直接用。
