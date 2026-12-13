# 09 · CR-02 模块契约与共享组件手册（**给 G 与 H 的唯一接口依据**）

> 作者：**F · 数据层与共享组件工程师**（CR-02 分工表：`docs/07-cr02-display-pages.md` §四）
> 上游依据：`docs/07`（变更单 R18–R23 / CR02-1..14）、`docs/08`（E 的设计稿，本文件逐条落地）、
> `docs/00-master-workflow.md` §六 **RUL-20 / RUL-21 / RUL-22**、`docs/02-architecture.md`（分层与 schema）。
> 交付范围：`src/js/core/constants.js`、`src/js/api/mock-api.js`、`src/styles/tokens.css`、
> `src/styles/components.css`、`src/js/components/*.js`（新增 15 个）、`tools/validate.mjs`、本文件。
> **F 不实现任何页面**：分类页 / 详情页 / 搜索结果页归 **G**；购物车 / 订单 / 个人中心归 **H**。

---

## 交接摘要（给 G 与 H）

1. **数据层只增不改**：既有接口签名与旧字段**一个都没动**；`getProducts` 只多了
   `page / pageSize / pageCount / paginated / facets / applied`；`getProduct` 只多了
   `reviews / params / skuGroups / services / distribution`。老调用原样可用。
2. **可以直接调用**：`api.getProducts({ categoryId, q, sort, brands, price, tags, priceMin, priceMax, page, pageSize })`、
   `api.getProduct(id)`、`api.getProductDetail(id)`（别名）、`api.updateOrderStatus({ orderId, action })`、
   `mockApi.skuStock(productId, specId)`、`mockApi.buildReviews(product)`。
3. **组件统一契约**：`render(props) -> HTMLElement`、`mount(el, props) -> cleanup()`、外加各自的纯函数方法；
   15 个组件全部在 `src/js/components/`，全部零依赖、无构建、`import` 带 `.js`。
4. **调用顺序（页面初始化推荐）**：
   `await api.bootstrap()`（由 `main.js` 已调用）→ `await api.getCategories()` → `await api.getProducts({...})`
   → 用返回的 `facets` 直接渲染 `filterPanel.render()` → 用 `filterValueFromQuery(query)` 还原 URL 状态；
   写 URL 用 `filterValueToQuery(value)`，两者**互逆**（已断言）。
5. **金额**：所有 `*Cents` 字段都是整数分；只有筛选的 `priceMin / priceMax`（URL 与面板输入）按**整数元**，
   `normalizeFilterValue()` 会自动 ×100 换算；格式化只走 `formatCents()`。
6. **三个最容易踩的坑**：
   1. **`getProducts({})` 仍然返回全部 18 条**（H1 硬约束）。分页只在**显式**传 `page` 或 `pageSize` 时生效；
      `total` 是「筛选后的总数」不是「当前页条数」，`pageCount` 在未分页时恒为 1。别把 `list.length` 当总数。
   2. **数量步进器只有一个合法类名 `.qty-stepper`**（RUL-20）：`.stepper` 是 `pages.css:128` 引导页步骤条
      （`flex-direction: column`），**任何页面都不得再用 `.stepper` 渲染数量控件**；实测外框 138×46px
      （A14 要求 ≤200×≤56）。
   3. **移动筛选抽屉是「同一份 DOM + 一个开关」**：必须 `openSheet(el, { scrim })` 打开（内部写
      `data-mode="sheet"`、`data-state="open"`、锁 `body` 滚动、`role="dialog"`），`closeSheet(el)` 关闭，
      并在页面挂载时调 `bindDesktopClose(el)`（跨 1024px 自动关闭，A26）。桌面端 `[data-action="filter-apply"]`
      必须保持 `hidden`（即时生效，不靠 CSS）。
7. **H 专用提示**：订单角标直接用 `updateOrderStatus()` 返回的 `stats` 刷新，**不要自己数**；
   购物车分组用 `groupByShop(getCart().lines)`，失效行用 `classifyCartLines(lines, productIndex)`。
8. **F 已跑通**：`node tools/validate.mjs` → **161 项断言全绿（exit 0）**；`node tools/qa-extra.mjs` → 107 项全绿；
   组件已在真实 Chrome 中渲染验证（桌面 1280 / 移动 390、360px 容器无横向溢出）。

---

## 0. 变更总览（文件归属与体量）

| 文件 | 处置 | 归属 | 说明 |
|---|---|---|---|
| `src/js/core/constants.js` | 修改（只增） | F | `SCHEMA_VERSION 2→3`、`SORT_OPTIONS` 追加「新品」、`ORDER_FILTERS` 追加「已取消」、新增枚举/文案/**纯派生函数** |
| `src/js/api/mock-api.js` | 修改（只增） | F | 商品派生字段、分页/筛选/排序、详情追加字段、店铺快照、`updateOrderStatus` |
| `src/styles/tokens.css` | 修改（只增） | F | 新增 9 个令牌（E §7.1），**不重复定义既有令牌** |
| `src/styles/components.css` | 修改（只增） | F | `.qty-stepper` 与 15 个组件的共享样式，**既有规则一行未改** |
| `src/js/components/*.js` | **新建 15 个** | F | 星级 / SKU / 数量 / 筛选 / 条件条 / 面包屑 / 排序 / 分页 / 空态 / 骨架 / 状态标签 / 店铺分组 / Tabs / 评价 / 参数表 |
| `tools/validate.mjs` | 修改（只增） | F | 116 → **161** 项断言，既有 116 项一字未改 |
| `docs/09-module-contracts-cr02.md` | **新建** | F | 本文件 |

**未触碰**（按 CR-02 §四 的文件归属，F 一律不改）：`index.html`、`src/styles/pages.css`、`pages-catalog.css`、
`pages-member.css`、`src/js/pages/**`、`src/js/router.js`、`src/js/store.js`、`src/js/components/product-card.js`（归 G）、
既有组件 `field.js` / `modal.js` / `toast.js`。

---

## 1. 模块契约表 · `core/constants.js`

### 1.1 新增/变更的常量（**全部只增，既有键名与文案一字未改**）

| 导出 | 类型 | 取值 / 说明 |
|---|---|---|
| `SCHEMA_VERSION` | number | **3**（原 2）。`bootstrap()` 只在版本不一致时重写目录与演示账号（副作用已知并接受） |
| `SORT_OPTIONS` | array | 追加第 5 项 `{ key:'new', label:'新品' }`；前 4 项与顺序不变 |
| `SORT_LABELS` | object | `{ default:'综合', sales:'销量', 'price-asc':'价格 ↑', 'price-desc':'价格 ↓', new:'新品' }`（由 `SORT_OPTIONS` 派生） |
| `ORDER_FILTERS` | array | 追加 `{ key:'canceled', label:'已取消' }`；第 4 项**仍是「配送中」**（RUL-21） |
| `CATALOG_PAGE_SIZE` / `CATALOG_PAGE_SIZE_MAX` | number | `12` / `60` |
| `SHOPS` | array | 4 个演示店铺 `{id,name,desc}`：`shop-fresh 周末鲜生` / `shop-market 囤货超市` / `shop-clean 洁净生活馆` / `shop-digital 数码运动旗舰店` |
| `SHOP_BY_CATEGORY` | object | 6 分类 → 4 店铺（E §5.3 逐条一致） |
| `PRODUCT_SERVICES` / `PRODUCT_SERVICE_KEYS` | array | 4 条服务承诺 `{key,icon,title,desc}`；键 `delivery/return/genuine/demo` |
| `AFTER_SALE_ITEMS` | array | 售后服务 Tab 的 4 条正文 `{key,title,text}` |
| `PRICE_RANGES` | array | 4 档价格（**单位分**，左闭右开）：`0-5000` 50 元以下 / `5000-10000` 50–100 元 / `10000-20000` 100–200 元 / `20000-` 200 元以上 |
| `PRICE_RANGE_ALL` | string | `'all'`（价格「全部」单选值） |
| `FILTER_TAGS` / `FILTER_TAG_KEYS` | array | `{key,label,short}`：`deal 只看周末特惠` / `weekend 只看周末达` / `inStock 仅看有货` |
| `SEED_LISTED_BASE` / `LISTED_STEP_MS` | number | `1714521600000` / `36h`（「新品」排序基准） |
| `SKU_COLOR_GROUP_ID/LABEL`、`SKU_COLOR_OPTIONS`、`SKU_OUT_OF_STOCK_IDS`、`SKU_COLOR_CATEGORY_ID` | — | 第二组「颜色」：`曜石黑 s-black` / `月光白 s-white(固定缺货)` |
| `CART_INVALID_REASONS` | object | `{ delisted:'已下架', 'out-of-stock':'已售罄', 'spec-missing':'规格已变更' }` |
| `ORDER_SHORTCUTS` | array | 个人中心四宫格（顺序固定）：`pending/paid/shipped/done` → 待付款/待发货/配送中/已完成 |
| `ORDER_ACTIONS` / `ORDER_ACTION_KEYS` | object/array | `pay→paid`（仅 pending）/ `cancel→canceled`（仅 pending）/ `confirm→done`（仅 shipped），各带 `label` 与 `toast` |
| `ORDER_ROW_ACTIONS` / `ORDER_ROW_ACTION_LABELS` | object | 每个状态出现的按钮与**固定顺序**（§5.5 第 1 条矩阵） |
| `MESSAGES.catalog / filter / rating / review / params / sort / breadcrumb / pagination / shop / toolGrid` | object | **新增**文案命名空间 |
| `MESSAGES.cart.* / orders.* / profile.* / product.* / category.*` | — | **新增键**（`title/shopCount/selectedCount/checkoutCount/invalidTitle/…`），既有键一字未改 |

### 1.2 新增纯函数（api 与 components 共用，**Node 可直接 import 断言**）

| 函数 | 签名 | 返回 / 语义 |
|---|---|---|
| `isSortKey(key)` | `(string) → boolean` | 是否合法排序键；非法回落 `default` |
| `formatCount(n)` | `(number) → string` | 千分位：`3260 → '3,260'`（与金额的 `formatCents` 分开） |
| `shopOfCategory(categoryId)` | `(string) → {id,name,desc}` | 未知分类回落 `囤货超市`，**绝不返回 undefined** |
| `shopNameOf(shopId)` | `(string) → string` | 店铺名反查 |
| `emptyFilterValue()` | `() → FilterValue` | `{brands:[],price:'',minCents:null,maxCents:null,tags:[]}` |
| `normalizeFilterValue(value)` | `(object) → FilterValue` | **唯一**内部形状；`min/max`（整数元）×100 → `minCents/maxCents`；非法档位/标签剔除；`min>max` 自动交换 |
| `isEmptyFilterValue(value)` | `(object) → boolean` | 无任何条件 |
| `matchFilterTag(product, tagKey)` | `(object,string) → boolean` | `deal`＝有 `dealId`；`weekend`＝标签含「周末达」或「冷链直发」；`inStock`＝`stock>0` |
| `matchFilterValue(product, value)` | `(object,object) → boolean` | 维度间「与」；品牌「或」；服务标签「与」；预设档位 **[min,max)**，自定义 min/max **闭区间** |
| `filterProducts(list, value)` | `(array,object) → array` | 空条件直通（返回副本） |
| `computeFacets(products, value)` | `(array,object) → {brands,prices,tags,total}` | 每项 `{value/label,count,disabled}`；**count = 除该维度自身外其余条件全部生效**（A4 口径） |
| `toFilterItems(value)` | `(object) → [{key,label,kind,value?}]` | chip 键：`brand:声阔` / `price` / `price-custom` / `tag:deal` |
| `removeFilterItem(value, key)` | `(object,string) → FilterValue` | 按 chip 键移除单个条件 |
| `filterValueToQuery(value)` / `filterValueFromQuery(query)` | `(object) → object` | URL 往返（**互逆**）：`{brands:'a,b', price:'10000-20000', min:'100', max:'200', tags:'deal,weekend'}` |
| `listedAtOf(index)` | `(number) → number` | `SEED_LISTED_BASE + index×36h` |
| `ratingScoreOf(product)` | `(object) → number` | `Math.round(好评率/2)/10`，0–5 一位小数 |
| `reviewCountOf(product)` | `(object) → number` | `max(12, round(sales×0.42))` |
| `skuStockOf(product, optionId)` | `(object,string) → number` | 单组取商品库存；`s-white` 固定 0 |
| `skuGroupsOf(product)` | `(object) → array` | 第一组来自 `specs`；`cat-digital` 追加 `g-color`（`priceAffects:false`） |
| `buildProductParams(product, categoryName)` | `(object,string) → [{label,value}]` | **7 行**：品牌/分类/规格/库存/已售/好评率/关键字（api 与 `spec-table.buildRows` 共用同一实现） |
| `resolveSkuSelection(product, selected, groups?)` | `→ {optionIds,label,deltaCents,priceCents,originPriceCents,stock,soldOut}` | SKU 联动（第二组不改价） |
| `decorateProduct(product, index, categoryNames)` | `→ product` | 写入 `ratingScore/reviewCount/shopId/shopName/listedAt/skuGroups/services/params` |
| `sortProductsBy(list, sortKey)` | `(array,string) → array` | 新数组；`default` 与旧 `getProducts` 口径逐字一致（deal 优先 → 销量降序） |
| `resolvePaging(total, page, pageSize)` | `→ {page,pageSize,pageCount,total,start,end}` | 页码夹到 `[1,pageCount]`；`pageSize` 夹到 `[1,60]` |
| `classifyCartLines(lines, productIndex)` | `(array, Map\|array\|object) → {valid,invalid,validCount,invalidCount}` | 失效行多出 `reason` 与 `reasonLabel` |
| `orderBadgeCount(stats, status)` | `(object,string) → number` | 缺字段/负数一律 0 |
| `memberLevelOf(orderCount)` | `(number) → {level,title,orderCount}` | 0–1→Lv.1；2–4→Lv.2；5–9→Lv.3；≥10→Lv.4 |
| `canApplyOrderAction(status, action)` | `(string,string) → boolean` | 流转矩阵判定 |
| `orderRowActions(status)` | `(string) → string[]` | 按状态给出按钮键（顺序固定） |
| `buildDistribution(reviews, total?)` | `(array,number?) → [{star,count,percent}]` | 5→1 星，**和恒为 100**（空样本全 0） |

> **分层说明（重要）**：这些纯函数放在 `core/constants.js`，是因为 `api/` 与 `components/` 都要用同一份口径
> （例如 `computeFacets` 既出现在 `getProducts` 的返回里，也被 `filter-panel.js` 复用）。
> 组件模块只**转出**（delegate）这些函数，不复制实现；`tools/validate.mjs` 有专门断言比对两份不得漂移。

### 1.3 组件模块的纯函数（`src/js/components/*.js`，Node 可断言）

| 函数 | 文件 | 语义 |
|---|---|---|
| `starsOf(value, max=5)` / `roundScore(v)` | `rating.js` | 四舍五入到 **0.5**，返回 `'full'\|'half'\|'empty'` 数组 |
| `isAllSelected(groups, selected)` | `sku-selector.js` | 每组都有合法选中项 |
| `clamp(value, min, max)` | `qty-stepper.js` | 整数夹取；非法输入回落 `min` |
| `flattenFacets(facets)` | `filter-panel.js` | `{'brand:声阔':{count,disabled},…}` |
| `computeFacets` | `filter-panel.js` | 转出 constants 的实现（同一函数） |
| `toItems(value)` | `active-filters.js` | 转出 `constants.toFilterItems` |
| `pageWindow(page, pageCount)` | `pagination.js` | 页码数组，>7 页带 `'…'` |
| `groupByShop(lines)` | `shop-group.js` | 保序分组 + `count/selectedCount/allSelected/someSelected` |
| `buildRows(product, categoryName)` | `spec-table.js` | 优先用 `product.params`，缺失时现场派生（与 api 同源） |
| `buildDistribution(reviews, total)` | `review-list.js` | 转出 constants 的实现 |
| `toneOf(status)` / `labelOf(status, label?)` | `order-status-tag.js` | 语义色 / 中文标签（含「配送中」） |

---

## 2. 模块契约表 · `api/mock-api.js`

### 2.1 `getProducts(params)` —— **只增字段，不改签名**

**入参**（全部可选，不传即旧行为）

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `categoryId` | string | `''` | 分类过滤（旧） |
| `q` | string | `''` | 关键词（旧，匹配 title/subtitle/tags） |
| `sort` | string | `'default'` | `default \| sales \| price-asc \| price-desc \| new`（新增 `new`） |
| `brands` | string[] \| `'a,b'` | `[]` | **多选，维度内「或」** |
| `price` | string | `''` | 价格档位键：`0-5000 \| 5000-10000 \| 10000-20000 \| 20000-` |
| `tags` | string[] \| `'a,b'` | `[]` | `deal \| weekend \| inStock`，**维度内「与」** |
| `priceMinCents` / `priceMaxCents` | number | `null` | 自定义价格（**分**，闭区间） |
| `priceMin` / `priceMax` | number | `null` | 自定义价格（**整数元**，等价于 ×100 分），与 URL 口径一致 |
| `page` / `pageSize` | number | 不传＝不分页 | **只有显式传参才切片**；`pageSize` 上限 60 |

**返回**（`ok:true` 时；新增字段已用 ★ 标出）

| 字段 | 类型 | 说明 |
|---|---|---|
| `list` | Product[] | 当前页（未分页时即全部命中项） |
| `total` | number | **筛选后的总数**（与分页无关） |
| `categoryId` / `q` / `sort` | string | 原样回显（`q` 为小写后的关键词） |
| ★ `page` | number | 未分页恒为 `1`；已分页为**夹取后**的页码 |
| ★ `pageSize` | number | 未分页时为 `total`（即「一页装完」） |
| ★ `pageCount` | number | 未分页恒为 `1`；空结果也为 `1` |
| ★ `paginated` | boolean | 是否发生了分页（便于页面决定渲染分页器还是全量） |
| ★ `facets` | object | `{brands:[{value,label,count,disabled}],prices:[{key,label,count,disabled}],tags:[{key,label,short,count,disabled}],total}` |
| ★ `applied` | object | 归一化后的筛选值 `{brands,price,minCents,maxCents,tags}` |

**错误约定**：本接口不返回 error（始终 `ok:true`）；空结果返回 `list: []`、`total: 0`，页面必须渲染空态（A9）。

### 2.2 `getProduct(productId)` / `getProductDetail(productId)` —— **只追加字段**

返回 `{ product, related, deliveryText, reviews, params, skuGroups, services, distribution }`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `product` | Product | 含全部派生字段（见 2.3） |
| `related` | Product[] | 同分类其它商品，最多 4 条（旧） |
| `deliveryText` | string | 例：`本周六 09:00–18:00 送达`（旧） |
| ★ `reviews` | Review[] | **6 条**确定性派生，不落库：`{id,nickname,avatarText,stars,date,specLabel,content}` |
| ★ `params` | `[{label,value}]` | 7 行参数表 |
| ★ `skuGroups` | array | SKU 分组（数码家电 2 组） |
| ★ `services` | array | 4 条服务承诺（`{key,icon,title,desc}`） |
| ★ `distribution` | `[{star,count,percent}]` | 5→1 星，和恒为 100 |

**错误约定**：`fail(ERROR_CODES.PRODUCT_NOT_FOUND, '商品不存在或已下架')`；`getProductDetail` 与 `getProduct` 返回**同构**。

### 2.3 Product 上的派生字段（已随目录写入 `sxg:products`）

| 字段 | 类型 | 规则 |
|---|---|---|
| `ratingScore` | number | `Math.round(rating/2)/10`（好评率 97 → **4.9**） |
| `reviewCount` | number | `Math.max(12, Math.round(sales*0.42))`（p-1013 sales 3260 → **1369**） |
| `shopId` / `shopName` | string | 由 `categoryId` 查 `SHOP_BY_CATEGORY` |
| `listedAt` | number | `SEED_LISTED_BASE + index×36h`（index = 种子数组下标 0–17） |
| `skuGroups` | array | `[{id,label,priceAffects,options:[{id,label,priceDeltaCents,stock}]}]` |
| `services` | string[] | `['delivery','return','genuine','demo']` |
| `params` | `[{label,value}]` | 7 行（与 `spec-table.buildRows` 完全一致，已断言） |

### 2.4 `updateOrderStatus({ orderId, action })` —— **新增（RUL-22 批准）**

| action | 允许的起始状态 | 结果状态 | 返回的 `toast` |
|---|---|---|---|
| `pay` | `pending` | `paid`（写 `paidAt`） | `订单已标记为待发货` |
| `cancel` | `pending` | `canceled`（写 `canceledAt`） | `订单已取消` |
| `confirm` | `shipped` | `done`（写 `receivedAt`） | `已确认收货` |

**返回**：`{ order, stats, action, status, toast }`，其中 `order` 是写回后的完整订单（含 `statusLabel`），
`stats` 是**全量角标** `{all,pending,paid,shipped,done,canceled}`（页面直接用它刷新分栏角标，不要自己数）。

**错误约定**：
- 未登录 → `fail(ERROR_CODES.UNAUTHORIZED, '请先登录')`
- 订单不存在 → `fail(ERROR_CODES.ORDER_NOT_FOUND, MESSAGES.orders.loadFailed, { field:'orderId' })`
- **非法流转 / 未知 action** → `fail(ERROR_CODES.ORDER_NOT_FOUND, '当前订单状态不支持该操作', { field:'action', data:{status, action} })`
  （E §5.5 指定用 `ORDER_NOT_FOUND`；**任何失败都不得改动订单**，已断言）

### 2.5 其它新增导出与快照字段

| 导出 | 签名 | 说明 |
|---|---|---|
| `skuStock(productId, specId)` | `(string,string) → number` | `s-white` → 0；商品不存在 → 0 |
| `buildReviews(product)` | `(object) → Review[]` | 6 条，种子 = `id` 字符码和（确定性，禁用 `Math.random`） |
| `CartLine.shopId / shopName / brand` | — | 加购时快照；**老购物车行在 `readCart` 时自动回填**（商品已下架的行保持原样，归入失效区） |
| `Order.shopId / shopName / shopCount` | — | 下单时取 `items[0].shopName`；多店铺用 `shopCount` 显示「等 n 家店铺」；两条**种子订单**也已补上 |

---

## 3. 组件契约表（15 个新建组件）

### 3.1 总表

| # | 组件 | 文件 | 对外方法 | 清理方式 | 复用页面 |
|---|---|---|---|---|---|
| 1 | 星级评分 | `src/js/components/rating.js` | `render` / `renderSummary` / `renderForProduct` / `starsOf` / `roundScore` / `mount` | `render` 无监听；`mount` 返回 `cleanup()` | 详情页 / 评价列表 / 商品卡 / 结果卡 |
| 2 | SKU 规格选择器 | `src/js/components/sku-selector.js` | `render` / `setSelected` / `readSelection` / `syncStock` / `isAllSelected` / `mount` | `mount` 返回 `cleanup()`，解绑组内键盘监听 | 商品详情页 |
| 3 | 数量步进器 | `src/js/components/qty-stepper.js` | `render` / `setValue` / `readValue` / `clamp` / `mount` | `mount` 返回 `cleanup()`，解绑 input/blur | 详情页（md）/ 购物车行（sm） |
| 4 | 筛选面板 | `src/js/components/filter-panel.js` | `render` / `renderScrim` / `readValue` / `applyDraft` / `resetPanel` / `updateCounts` / `openSheet` / `closeSheet` / `isOpen` / `bindDesktopClose` / `flattenFacets` / `computeFacets` / `mount` | `mount` 返回 `cleanup()`；`bindDesktopClose` 返回解绑函数 | 分类页（桌面侧栏 + 移动抽屉，**同一实例**） |
| 5 | 已选条件条 | `src/js/components/active-filters.js` | `render` / `toItems` / `mount` | `mount` 返回 `cleanup()` | 分类页 |
| 6 | 面包屑 | `src/js/components/breadcrumb.js` | `render` / `renderHome` / `mount` | `mount` 返回 `cleanup()` | 分类页 / 商品详情页 |
| 7 | 排序条 | `src/js/components/sort-bar.js` | `render` / `mount` | `mount` 返回 `cleanup()` | 分类页（5 项）/ 搜索结果页（4 项，值域不变） |
| 8 | 分页器 | `src/js/components/pagination.js` | `render` / `pageWindow` / `mount` | `mount` 返回 `cleanup()` | 分类页 / 搜索结果页（`variant:'load-more'`） |
| 9 | 空态 | `src/js/components/empty-state.js` | `render` / `mount` | `mount` 返回 `cleanup()` | 分类 / 搜索 / 购物车 / 订单 / 详情错误态 |
| 10 | 骨架屏 | `src/js/components/skeleton.js` | `render` / `grid` / `rows` / `mount` | `mount` 返回 `cleanup()` | 全部展示页 |
| 11 | 订单状态标签 | `src/js/components/order-status-tag.js` | `render` / `toneOf` / `labelOf` / `mount` | `mount` 返回 `cleanup()` | 订单页 / 订单卡 |
| 12 | 店铺分组 | `src/js/components/shop-group.js` | `render`（组头）/ `renderSection`（整组）/ `groupByShop` / `mount` | `mount` 返回 `cleanup()` | 购物车 / 订单卡头 |
| 13 | Tabs | `src/js/components/tabs.js` | `render` / `setActive` / `readActive` / `bindKeyboard` / `mount` | `mount` 返回 `cleanup()`；`bindKeyboard` 返回解绑函数 | 详情页 4 栏 / 订单页 6 栏 |
| 14 | 评价区 | `src/js/components/review-list.js` | `render` / `renderDistribution` / `buildDistribution` / `mount` | `mount` 返回 `cleanup()` | 详情页评价 Tab |
| 15 | 规格参数表 | `src/js/components/spec-table.js` | `render` / `buildRows` / `mount` | `mount` 返回 `cleanup()` | 详情页参数 Tab |

**统一契约**：`render(props) -> HTMLElement`（**只创建、不插入**）；`mount(el, props) -> cleanup()`
（清空 `el`、插入、返回清理函数：解绑事件并移除节点）。事件一律挂在**组件自己返回的节点**上，
节点被移除即随之失效；`mount` 的 `cleanup()` 用于「提前卸载」场景。

### 3.2 逐组件 props、DOM 与钩子

#### 1) `rating.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `value` | number | `0` | 5 分制 |
| `max` | number | `5` | 星数 |
| `size` | `'sm'\|'md'` | `'sm'` | md 用于详情页评分行 |
| `showValue` | boolean | `false` | 是否在星后追加「x 分」 |
| `label` | string | `''` | `aria-label` 覆盖 |

`renderSummary({ score, count, sales, stock, onGoto })`：
`<button class="rating-summary rating-summary--action" data-role="rating-summary" data-score="4.9" data-count="1369" data-action="goto-reviews">`
（未传 `onGoto` 时是 `<div>`），内含
`[data-role="rating-stars"][data-value]`（`role="img"` + `aria-label`）、`.rating-summary__score`（`4.9 分 · 1,369 条评价`）、
`[data-role="sales"]`（`已售 3,260`）、`[data-role="stock-hint"]`（`库存 200 件` / `已售罄`）。

#### 2) `sku-selector.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `groups` | array | `[]` | 直接传 `product.skuGroups` |
| `selected` | object | `{}` | `{ 'g-1':'s-pro', 'g-color':'s-black' }`，缺省自动选每组第一个非缺货项 |
| `onChange` | fn | `null` | `(selected, {groupId, optionId})` |
| `disabled` | boolean | `false` | 整组不可选（售罄） |

DOM：`div.sku-selector[data-role="sku-selector"]` → `div.sku-group[data-role="sku-group"][data-group-id][role="radiogroup"][aria-label]`
→ `span.sku-group__title[data-role="sku-group-title"]` + `div.sku-group__options` →
`button.sku-option[role="radio"][data-role="sku-option"][data-action="pick-sku"][data-group-id][data-option-id][aria-checked]`
（内部 `span.sku-option__label` / `span.sku-option__delta[data-role="sku-delta"]` / `span.sku-option__badge`＝「缺货」）。
选中态：`aria-checked="true"` + `.is-selected`；缺货：`disabled` + `aria-disabled="true"` + 角标。
键盘：组内 ←/→/Home/End 移动并选中（跳过缺货项）。

#### 3) `qty-stepper.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `value` | number | `1` | 初始值 |
| `min` / `max` | number | `1` / `99` | 上下限（详情页 `max = min(99, sku.stock)`） |
| `size` | `'sm'\|'md'` | `'md'` | sm 用于购物车行（视觉 36px） |
| `name` | string | `'quantity'` | 写入 `data-control="{name}"` 与 `data-field="{name}"` |
| `disabled` | boolean | `false` | 整体禁用（售罄） |
| `onChange` | fn | `null` | `(value, { reason, min, max })`，`reason ∈ step \| limit \| blur \| blur-invalid \| blur-over` |

DOM：`div.qty-stepper.qty-stepper--{size}[data-role="qty-stepper"][data-field][data-min][data-max]`
→ `button.qty-stepper__btn[data-action="qty-minus"][aria-label="减少数量"]` +
`input.qty-stepper__value[data-control="{name}"][inputmode="numeric"][aria-label]` +
`button.qty-stepper__btn[data-action="qty-plus"][aria-label="增加数量"]`。

**边界（与 A14/A15 对齐）**：到达上下限时按钮置**原生 disabled**（A14 断言 `disabled`）；
输入框失焦时：非数字/0/负数/小数 → 回弹 `min` 并回调 `reason:'blur-invalid'`（页面 Toast「数量需在 1–99 之间」）；
超过 `max` → 夹到 `max` 并回调 `reason:'blur-over'`（页面 Toast「库存不足，仅剩 {n} 件」）；
点「+」达到上限时回调 `reason:'limit'`（页面 Toast「已达该商品限购数量」）。
**组件自身不弹 Toast**（保持通用），文案由页面决定。

#### 4) `filter-panel.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `facets` | object | `null` | **直接用 `getProducts()` 返回的 `facets`** |
| `value` | object | `{}` | 当前筛选值（可用 `filterValueFromQuery(query)` 构造） |
| `mode` | `'inline'\|'sheet'` | `'inline'` | 桌面恒定 inline；移动打开抽屉时置 sheet |
| `resultCount` | number | `0` | 「查看 N 件商品」的实时命中数 |
| `onChange` | fn | `null` | 面板内任何改动：`(value, { source, mode })`，`source ∈ brand\|price\|tag\|custom\|reset` |
| `onApply` | fn | `null` | **确认语义**：inline 模式下等价于 onChange；sheet 模式下点「查看 N 件商品」时触发 |
| `onReset` | fn | `null` | 点「重置」后触发（同时也会触发 `onChange(reset)`） |
| `onClose` | fn | `null` | 点抽屉右上角「×」 |
| `hidden` | boolean | `false` | 整块隐藏 |
| `applyHidden` | boolean\|null | `null` | 缺省＝`mode!=='sheet'`（桌面隐藏，符合 §6.2） |

DOM：`section.filter-panel[data-role="filter-panel"][data-mode][data-state?][aria-labelledby]`
→ `.filter-panel__head`（`h2.filter-panel__title#…` + `button.filter-panel__close[data-action="close-filter"][aria-label="关闭筛选"]`）
→ **3 个 `fieldset.filter-panel__group` + `legend.filter-panel__legend`**：
品牌（`label.checkbox.filter-panel__option[data-facet="brand:声阔"]` + `input[data-action="filter-brand"][data-brand]`）、
价格（`input[type=radio][data-action="filter-price"][data-price="all|0-5000|…"]` + 自定义 `input[data-field="priceMin"|"priceMax"]`）、
服务（`input[data-action="filter-tag"][data-filter-tag]`）；每个选项右侧 `span.filter-panel__count[data-role="facet-count"][data-facet]`
→ 底部 `.filter-panel__foot`：`[data-action="filter-reset"]` 重置 + `[data-action="filter-apply"]` 查看 N 件商品。

抽屉三件套：
`filterPanel.renderScrim({ onClick })` → `button[data-role="filter-scrim"]`（**与面板同级**，桌面 CSS 隐藏）；
`openSheet(el, { scrim })` → 写 `data-mode="sheet"` + `data-state="open"` + `role="dialog"` + `aria-modal="true"`，
锁定 `body` 滚动并把焦点移入面板第一个可聚焦元素；
`closeSheet(el, { scrim, trigger })` → 清状态、恢复 `body` 滚动、焦点回到「筛选」按钮（或 `trigger`）；
`bindDesktopClose(el)` → `matchMedia('(min-width:1024px)')` 跨越时自动关闭（A26），返回解绑函数；
`updateCounts(el, facets)` → 刷新命中数与禁用态；`readValue(el)` / `applyDraft(el)` → 读取面板草稿（内部为分）。

#### 5) `active-filters.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `items` | array | `[]` | `[{key,label}]`，用 `toItems(filterValue)` 生成 |
| `onRemove` | fn | `null` | `(key, item)` |
| `onClear` | fn | `null` | 点「清空全部」 |
| `hidden` | boolean\|null | `null` | 缺省＝`items.length === 0` 自动隐藏（无筛选时不占位） |

DOM：`div.active-filters[data-role="active-filters"][role="group"][hidden]` → `ul.active-filters__list` →
`button.chip.chip--removable[data-action="remove-filter"][data-filter-key][aria-label="移除筛选条件 品牌：声阔"]`
（内含装饰性 `span.chip__close` ×）+ `button.active-filters__clear[data-action="clear-filters"]`（清空全部）。

#### 6) `breadcrumb.js`

`render({ items, scrollable })`：`items=[{label,href?,type?}]`，`type ∈ home|category|sub|product`（缺省按位置推断）。
DOM：`nav.breadcrumb[data-role="breadcrumb"][aria-label="面包屑"]`（移动传 `scrollable:true` 得 `.breadcrumb--scroll`）
→ `ol.breadcrumb__list` → `li.breadcrumb__item[data-crumb]` → `a.breadcrumb__link[href]` 或末项
`span.breadcrumb__current[aria-current="page"]`（**不可点、不聚焦**）；分隔符 `span.breadcrumb__sep[aria-hidden]`＝「›」。

#### 7) `sort-bar.js`

`render({ options, value, label, onSelect, id, role })`（`role` 默认 `'sort-bar'`）。
DOM：`div.sortbar[data-role][role="group"][aria-label="排序方式"]` →（可选）`span.sortbar__label` +
`button.sortbar__item[data-action="sort"][data-sort][aria-pressed]`，当前项加 `.is-active`。
**沿用既有类名 `.sortbar/.sortbar__item` 与既有钩子 `[data-action="sort"][data-sort]`**（pages.css 已提供视觉，勿重写）。

#### 8) `pagination.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `variant` | `'pager'\|'load-more'` | `'pager'` | 桌面用 pager，移动用 load-more（搜索结果页复用 load-more） |
| `page` / `pageCount` / `total` | number | `1/1/0` | pager 用 |
| `remaining` / `nextPage` | number | `0/0` | load-more 用（还剩 N 件） |
| `loading` | boolean | `false` | load-more 按钮转圈 + `aria-busy` |
| `onPage` | fn | `null` | 收到 `'prev' \| 'next' \| 页码 \| undefined`（load-more 时 undefined＝下一页） |

DOM：pager → `nav.pagination[data-role="pagination"][aria-label="分页"]` +
`button.pagination__btn[data-action="page"][data-page="prev|next|{n}"][aria-current?][disabled?]` + `span.pagination__gap`（…）；
load-more → `div.load-more[data-role="load-more"]` + `button[data-action="load-more"]`（文案「加载更多（还剩 {n} 件）」），
全部加载完时替换为 `p.load-more__done[data-role="load-more-done"]`＝「已显示全部 {n} 件商品」（非按钮）。

#### 9) `empty-state.js`

`render({ icon='🔍', title, desc, primary, secondary, hidden, titleId })`，按钮形如
`{ text:'清空筛选条件', action:'clear-filters', onClick }`。
DOM：`div.empty-state[data-role="empty-state"][hidden]` → `p.empty-state__icon` + `h2.empty-state__title[tabindex="-1"]`
+ `p.empty-state__desc` + `div.empty-state__actions` → `button.btn.btn--primary[data-role="empty-action"][data-action]`。
标题为 `<h2>`（H3：每页只能有一个 `<h1>`）；筛选无结果时把焦点移到该标题。

#### 10) `skeleton.js`

`render({ variant, count, role })`，`variant ∈ card-grid | row-card | order-card | cart-line | review | detail`；
`grid(count=6, role='grid-skeleton')` / `rows(count=3, variant='order-card', role='list-skeleton')`。
DOM：`div.skeleton-grid[data-role]` 或 `div.skeleton-list[data-role]`，整块 `aria-hidden="true"`；
卡片骨架复用既有 `.product-card--skeleton`，其余用 `.skeleton--row/--card/--cart-line/--review/--detail`。

#### 11) `order-status-tag.js`

`render({ status, label, className })` → `span.tag.tag--{tone}.order-status-tag[data-role="order-status"][data-status][data-tone]`。
`toneOf(status)`：`warning/info/accent/success/muted`；`labelOf(status)` 缺省取 `ORDER_STATUS_LABEL`（含「配送中」）。
**文字与颜色同时存在**，不得只靠颜色。

#### 12) `shop-group.js`

`groupByShop(lines)` → `[{shopId,shopName,key,lines,count,selectedCount,allSelected,someSelected}]`（**保序**；`count` 按 `qty` 累加）。
`render({ shopName, count, checked, indeterminate, readonly, onToggle, ariaLabel })` → 组头
`div.shop-group__head[data-role="shop-head"]` →（非只读时）`label.checkbox.shop-group__check` +
`input[type=checkbox][data-action="toggle-shop"][aria-label="选择 {name} 的全部商品"]`（半选时 `input.indeterminate = true`）
+ `span.shop-group__name` + `span.shop-group__sep`（·）+ `span.shop-group__count[data-role="shop-count"]`（共 N 件）。
`renderSection({ shopId, shopName, count, checked, indeterminate, readonly, onToggle, children })` →
`section.shop-group[data-role="shop-group"][data-shop-id][data-shop-name]` = 组头 + `div.shop-group__body`。
**注意**：`.cart-line` 必须由页面作为 `children` 传入并保持原类名（probe.mjs 断言）。

#### 13) `tabs.js`

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `items` | array | `[]` | `[{key,label,count?}]`（`count` 渲染为 `.tabs__count`＝`(1,369)`） |
| `value` | string | `''` | 当前 key |
| `scrollable` | boolean | `true` | 移动端横滚（`.tabs--scroll`） |
| `onSelect` | fn | `null` | `(key)` |
| `action` | string | `'switch-detail-tab'` | 订单页传 `'filter-status'` |
| `keyName` | string | `'tab'` | 订单页传 `'status'`（渲染 `data-status`） |
| `role` | string | `'detail-tabs'` | `data-role` 值（订单页建议 `'order-tabs'`） |
| `panelIdPrefix` | string | `''` | 传了就自动生成 `id`/`aria-controls`（**同一页面务必唯一**，防重复 id） |

DOM：`div.tabs[data-role][role="tablist"]` → `button.tabs__item[role="tab"][data-action][data-{keyName}][aria-selected][tabindex]`。
键盘：←/→ 移动并激活、Home/End 首尾；`setActive(el,key)` / `readActive(el)` / `bindKeyboard(el)->off`。

#### 14) `review-list.js`

`render({ reviews, score, total, distribution, withDistribution=true })` →
`div.review-block[data-role="reviews"]` → `div.rating-bars[data-role="rating-bars"][data-total]`
（每行 `div.rating-bars__row[data-star="5"][role="img"][aria-label="5 星占 83%"]`，内含 `span.rating-bars__track` →
`span.rating-bars__fill[data-role="rating-bar"][style="width:83%"]` 与 `span.rating-bars__percent`）
→ `ul.review-list[data-role="review-list"]` → `li.review-item[data-role="review-item"][data-review-id]`，单条含
`[data-role="review-avatar"]`（`aria-hidden`）/ `[data-role="review-nick"]` / `[data-role="review-stars"]` /
`[data-role="review-date"]` / `[data-role="review-spec"]`（`规格：…`）/ `[data-role="review-text"]`。
空态：`p.review-list__empty[data-role="review-empty"]`＝「暂无评价，成为第一个评价的人」。

#### 15) `spec-table.js`

`buildRows(product, categoryName)`（优先 `product.params`）与 `render({ rows, caption, empty })` →
`table.spec-table[data-role="spec-table"]` + `caption.sr-only`（「规格参数」）+ 每行 `th[scope="row"]` / `td`；
无数据时 `p.spec-table__empty[data-role="spec-table-empty"]`＝「暂无参数信息」。

---

## 4. CSS 契约（`src/styles/tokens.css` + `src/styles/components.css`）

### 4.1 新增令牌（9 个，写入 `tokens.css` 末尾的新 `:root` 块）

| 令牌 | 值 | 用途 |
|---|---|---|
| `--sidebar-w` | `220px` | 分类树 / 筛选侧栏宽度 |
| `--gallery-w` | `460px` | 详情页主图列宽 |
| `--thumb-size` | `72px` | 详情页缩略图 |
| `--thumb-size--sm` | `64px` | 购物车行 / 订单行缩略图 |
| `--action-bar-h` | `56px` | 详情页移动吸底操作栏 |
| `--sheet-max-h` | `78vh` | 移动筛选抽屉最大高度 |
| `--z-drawer-scrim` | `900` | 抽屉遮罩（> 导航 100，< Modal 1000） |
| `--z-drawer` | `910` | 抽屉本体 |
| `--z-action-bar` | `120` | 详情页吸底栏（必须 > `--z-tabbar: 100`） |

**E §7.2 纪律**：本次**零新增**颜色 / 字号 / 行高 / 圆角 / 阴影 / 间距令牌——需要强调色请用
`--color-brand-500/600/700`、`--color-accent-600`、`--color-danger`；星星空星用 `--color-ink-200`。

### 4.2 新增类名清单（全部写在 `components.css` 的 CR-02 区块，**既有规则一行未改**）

| 组件 | 类名（含 BEM 修饰符） |
|---|---|
| 数量步进器 | `.qty-stepper`、`.qty-stepper__btn`、`.qty-stepper__value`、`.qty-stepper--sm` |
| 星级评分 | `.rating`、`.rating__star`（`.is-full` / `.is-half` / `.is-empty`）、`.rating__value`、`.rating--md`、`.rating-summary`、`.rating-summary__score`、`.rating-summary--action` |
| SKU | `.sku-selector`、`.sku-group`、`.sku-group__title`、`.sku-group__options`、`.sku-option`（`.is-selected`）、`.sku-option__label`、`.sku-option__delta`、`.sku-option__badge` |
| 筛选面板 | `.filter-panel`、`.filter-panel__head/__title/__close/__group/__legend/__option/__count/__range/__inputs/__foot`、`.filter-scrim` |
| 已选条件 | `.active-filters`、`.active-filters__list`、`.active-filters__clear`、`.chip--removable`、`.chip__close` |
| 面包屑 | `.breadcrumb`、`.breadcrumb__list/__item/__link/__current/__sep`、`.breadcrumb--scroll` |
| 排序条 | `.sortbar__label`（`.sortbar` / `.sortbar__item` / `.is-active` 来自 pages.css，**沿用**） |
| 分页 | `.pagination`、`.pagination__btn`、`.pagination__gap`、`.load-more`、`.load-more__done` |
| 空态 / 骨架 | `.empty-state__actions`、`.skeleton--row/--review/--cart-line/--detail`、`.skeleton-list` |
| 订单标签 / 店铺分组 | `.order-status-tag`、`.shop-group`、`.shop-group__head/__check/__name/__sep/__count/__body` |
| Tabs | `.tabs__count`（`.tabs` / `.tabs__item` / `.is-active` 来自 components.css 既有规则，**沿用**） |
| 评价区 | `.review-block`、`.rating-bars`、`.rating-bars__row/__label/__track/__fill/__percent`、`.review-list`、`.review-item`、`.review-item__head/__avatar/__nick/__date/__spec/__text`、`.review-list__empty` |
| 参数表 | `.spec-table`、`.spec-table__empty` |
| 服务承诺 | `.service-item`、`.service-item__icon/__title/__desc` |

### 4.3 **禁止跨页面复用/改写的类名（硬约束）**

| 类名 | 原因 |
|---|---|
| `.stepper`、`.stepper__bar`、`.stepper__seg`、`.stepper__labels` | **引导页步骤条专用**（`pages.css:128`）。数量控件必须用 `.qty-stepper`（RUL-20）；`pages.css` 在 CR-02 期间冻结 |
| `.sortbar`、`.sortbar__item` | 分类页与搜索结果页**共用同一视觉**，只允许通过 `is-active` / `aria-pressed` 表达状态，不要新增第二套排序条样式 |
| `.cart-line`、`.order-card`、`.account-card` | 既有断言红线（`.qa/probe.mjs`），只能增强不得改名 |
| `.empty-state*` | 既有组件（`qa-extra` K4 断言 `.empty-state{display:flex}`），不得改 `display` |
| `.qty-stepper*` | 只有 F 的组件用；页面不要在自己文件里重定义（避免第二份口径） |
| `.rating*`、`.sku-*`、`.filter-panel*`、`.review-*`、`.spec-table*` | 组件专属；页面如需微调请用**外层容器**类（写在 `pages-catalog.css` / `pages-member.css`） |

**双端一份 DOM**：`.filter-panel[data-mode="sheet"]` 的抽屉定位由 `data-mode` 决定，
`@media (min-width:1024px)` 里已强制复位为静态块（A26 兜底）；页面**不要**用 `window.innerWidth` 分支。

---

## 5. 冻结清单（照抄 E §5.4 + F 实际确认）

| 类别 | 冻结内容 | 断言来源 |
|---|---|---|
| 接口签名 | `getProducts({ categoryId, q, sort })` 与返回 `{ list, total, categoryId, q, sort }` | `tools/validate.mjs` |
| 接口签名 | `getOrders({ status })` → `{ orders, stats, status, savedCents }` | 订单页 / 个人中心 |
| 接口签名 | `getCart()` → `{ lines, totals }`；`addToCart/updateCartLine/removeCartLine/setAllCartSelected/clearCart` 不变 | 购物车 |
| 种子规模 | **18 商品 / 6 分类 / 2 演示账号 / 2 条示例订单** / `schemaVersion === SCHEMA_VERSION(3)` | `validate.mjs`（`catalog===18`、`categories.length===6`、`getProducts({}).data.list.length===18`） |
| 分页默认 | `getProducts({})` **不带分页参数必须返回全部 18 条** | `validate.mjs:716` + CR-02 H1 |
| DOM 钩子 | `[data-action="sort"][data-sort]`、`[data-action="add-to-cart"]`、`[data-action="checkout"]`、`[data-role="payment-notice"]`、`[data-action="toggle-all"]`、`[data-action="toggle-line"]`、`[data-action="remove-line"]`、`[data-action="qty-minus"]`、`[data-action="qty-plus"]`、`[data-control="quantity"]` | `.qa/probe.mjs:183/238/243`、`tools/attack.mjs:288/290` |
| DOM 类名 | `.cart-line`、`.order-card`、`.account-card`、`[data-role="empty-state"]`、`[data-role="onboarding-stepper"]`、`.stepper`（引导页） | `.qa/probe.mjs:183/191/198/249/253`、`tools/attack.mjs:180` |
| 文案 | 「配送中」「已完成」（订单）、「购物车还是空的」、「原木抽纸」、「¥39.90」格式化结果、「资料完善度」/「资料已完善」 | `.qa/probe.mjs:186/194/200/201/253` |
| 路由 hash | `#/product/{id}` 不切 Tab 时不得被追加重写；`#/search?q=&sort=&page=` 形态不变；`#/cart` 不带 query | `.qa/probe.mjs:153`、`tools/qa-extra.mjs:193` |
| 元数据 | 每页只有一个 `<h1>`；搜索页 `<h1>` 必须是关键词原文 | `tools/attack.mjs:408` |
| **F 补充确认** | `MESSAGES` 既有键（`cart.emptyTitle`、`orders.emptyTitle`、`profile.completeness`、`product.serviceReturn` 等）逐字未改；`ORDER_STATUS_LABEL.shipped === '配送中'`；`ORDER_FILTERS[3].label === '配送中'`；`SORT_OPTIONS` 前 4 项顺序与标签未改 | `tools/validate.mjs` CR-02-2 / CR-02-3 |

---

## 6. 数据示例（**从真实运行中复制**：临时探针 `node .build/f-samples.mjs` 的 stdout，探针已在交付前删除；`SCHEMA_VERSION = 3`）

### 6.1 `getProduct('p-1013')`

```jsonc
// detail.data 的键（顺序即实际返回顺序）
{ "product": {…}, "related": […], "deliveryText": "本周六 09:00–18:00 送达",
  "reviews": [ … 6 条 … ], "params": [ … 7 行 … ], "skuGroups": [ … ],
  "services": [ … 4 条 … ], "distribution": [ … 5 档 … ] }

// product 的键（26 个；末尾 8 个是 CR-02 新增派生字段）
"id,title,subtitle,categoryId,brand,keywords,priceCents,originPriceCents,sales,tags,emoji,stock,
 specLabel,specs,dealId,rating,desc,
 ratingScore,reviewCount,shopId,shopName,listedAt,skuGroups,services,params"

// related
"p-1014,p-1015,p-1017,p-1018"

// reviews[0]
{"id":"rv-p-1013-1","nickname":"周末买手***","avatarText":"周","stars":5,
 "date":"2024-04-14","specLabel":"标准版","content":"和描述基本一致，细节做工到位，家里人满意。"}

// distribution（star/count/percent，和 = 100）
[{"star":5,"count":5,"percent":83},{"star":4,"count":1,"percent":17},{"star":3,"count":0,"percent":0},
 {"star":2,"count":0,"percent":0},{"star":1,"count":0,"percent":0}]

// skuGroups
[{"id":"g-1","label":"规格","priceAffects":true,
  "options":[{"id":"s-std","label":"标准版","priceDeltaCents":0,"stock":200},
             {"id":"s-pro","label":"降噪版","priceDeltaCents":8000,"stock":200}]},
 {"id":"g-color","label":"颜色","priceAffects":false,
  "options":[{"id":"s-black","label":"曜石黑","priceDeltaCents":0,"stock":200},
             {"id":"s-white","label":"月光白","priceDeltaCents":0,"stock":0}]}]

// params（7 行）
[{"label":"品牌","value":"声阔"},{"label":"分类","value":"数码家电"},{"label":"规格","value":"标准版 / 降噪版"},
 {"label":"库存","value":"200 件"},{"label":"已售","value":"3260 件"},{"label":"好评率","value":"97%"},
 {"label":"关键字","value":"耳机、无线耳机、蓝牙耳机、半入耳、入耳式耳机、运动耳机"}]

// services
[{"key":"delivery","icon":"truck","title":"周末达","desc":"本周六或周日 09:00–18:00 送达"},
 {"key":"return","icon":"refresh","title":"7 天无理由退换","desc":"签收后 7 天内不影响二次销售可退换"},
 {"key":"genuine","icon":"shield","title":"正品保障","desc":"假一赔十"},
 {"key":"demo","icon":"info","title":"演示环境不接入支付","desc":"下单不产生真实扣款"}]
```

**p-1013 的关键派生值（G 直接可用，禁止硬编码 E 稿的示例值）**：
`ratingScore = 4.9`、`reviewCount = 1369`、`shopName = 数码运动旗舰店`、
`listedAt = 1716681600000`（下标 12）、`skuGroups.length = 2`。

### 6.2 `getProducts({ page: 1, pageSize: 9 })`

```jsonc
// 顶层（新增字段：page / pageSize / pageCount / paginated / facets / applied）
{"list": [ …9 条… ], "total": 18, "categoryId": "", "q": "", "sort": "default",
 "page": 1, "pageSize": 9, "pageCount": 2, "paginated": true,
 "applied": {"brands":[],"price":"","minCents":null,"maxCents":null,"tags":[]}}

// list 的 id 顺序（default = 促销优先 → 销量降序）
"p-1010,p-1008,p-1004,p-1007,p-1001,p-1011,p-1005,p-1002,p-1003"
// 第 2 页（page:2）为剩下 9 条，与第 1 页零交集（已断言）

// facets
{"brands":[{"value":"智利果园","label":"智利果园","count":1,"disabled":false}, … 共 17 个品牌 …,
           {"value":"声阔","label":"声阔","count":2,"disabled":false}, …],
 "prices":[{"key":"0-5000","label":"50 元以下","count":8,"disabled":false},
           {"key":"5000-10000","label":"50–100 元","count":4,"disabled":false},
           {"key":"10000-20000","label":"100–200 元","count":4,"disabled":false},
           {"key":"20000-","label":"200 元以上","count":2,"disabled":false}],
 "tags":[{"key":"deal","label":"只看周末特惠","short":"周末特惠","count":9,"disabled":false},
         {"key":"weekend","label":"只看周末达","short":"周末达","count":6,"disabled":false},
         {"key":"inStock","label":"仅看有货","short":"有货","count":18,"disabled":false}],
 "total":18}

// list[0]（完整一条，便于对照字段）
{"id":"p-1010","title":"原木抽纸 3 层 100 抽 24 包","subtitle":"家庭装囤货，柔韧不掉屑",
 "categoryId":"cat-home","priceCents":3990,"originPriceCents":5990,"sales":8821,
 "tags":["周末特惠","家庭装"],"emoji":"🧻","stock":500,"specLabel":"规格",
 "specs":[{"id":"s-24","label":"24 包","priceDeltaCents":0},{"id":"s-48","label":"48 包","priceDeltaCents":3400}],
 "dealId":"promo-sun","rating":97,"desc":[…],"brand":"原木工坊","keywords":["抽纸","纸巾","面巾纸","纸","家庭装"],
 "ratingScore":4.9,"reviewCount":3705,"shopId":"shop-clean","shopName":"洁净生活馆","listedAt":1715688000000,
 "skuGroups":[{"id":"g-1","label":"规格","priceAffects":true,
   "options":[{"id":"s-24","label":"24 包","priceDeltaCents":0,"stock":500},
              {"id":"s-48","label":"48 包","priceDeltaCents":3400,"stock":500}]}],
 "services":["delivery","return","genuine","demo"],
 "params":[{"label":"品牌","value":"原木工坊"},{"label":"分类","value":"家清日用"},{"label":"规格","value":"24 包 / 48 包"},
           {"label":"库存","value":"500 件"},{"label":"已售","value":"8821 件"},{"label":"好评率","value":"97%"},
           {"label":"关键字","value":"抽纸、纸巾、面巾纸、纸、家庭装"}]}
```

### 6.3 典型筛选返回（A3 / A4 / A9 口径）

| 调用 | `total` | `list` |
|---|---|---|
| `getProducts({ brands:['声阔'] })` | 2 | `p-1013`(¥199.00)、`p-1014`(¥499.00) |
| `getProducts({ brands:['声阔'], price:'10000-20000' })` | 1 | `p-1013` |
| `getProducts({ brands:['声阔'], price:'0-5000' })` | 0 | `[]`（页面渲染空态，**不得白屏**） |
| `getProducts({ page:1, pageSize:12 })` | 18 | 12 条；`page:2` → 6 条，零交集 |
| `getProducts({ sort:'new' })` | 18 | 首件 `p-1018`（`listedAt` 最大） |

---

## 7. 对上游产物的调整点（F 登记，供主代理与质检员核对）

| 编号 | 相对哪份产物 | 不一致之处 | 理由 | 影响面 |
|---|---|---|---|---|
| F-A1 | `docs/08` §5.2 `ratingScore` 行 | E 的规则列写 `Math.round(rating/2)/10`，括注示例却写「97 → 4.85 → 4.8」——两者自相矛盾（按规则得 **4.9**） | 规则列标注「**必须按此实现**」，示例列取自淘宝/京东截图的范式值；本实现以规则列为准并已断言 | p-1013 评分显示 4.9（非 4.8）；无断言依赖该示例值（CR02-6..9 不校验分值） |
| F-A2 | `docs/08` §5.2 `reviewCount` 行 | 示例值写 `3260`，规则 `Math.max(12, round(sales×0.42))` 得 **1369** | 同上（示例值与 `sales` 混写） | 评分行显示「4.9 分 · 1,369 条评价」；评价 Tab 计数同步 |
| F-A3 | `docs/08` §5.2 `weekend` 标签口径 | E 只给了筛选标签的键名，未定义「周末达」命中规则 | 采用「标签含『周末达』或『冷链直发』」→ 命中 **6 件**，与 E §3.1.1 线框图里的 `只看周末达(6)` 完全吻合 | 命中数由 `facets` 实时计算，页面不得写死 |
| F-A4 | `docs/08` §5.2 `deal` 标签命中数 | E 线框图写 `只看周末特惠(8)`，实际种子有 **9** 件带 `dealId` | 促销种子（`promo-sat` 4 件 + `promo-sun` 5 件）从未变过，线框图数字为示意图 | `facets` 返回 9；不影响任何断言 |
| F-A5 | `docs/08` §3.1.3 自定义价格单位 | E 写 `data-field="priceMin"`（单位元），而 §5.5 的接口参数名是 `priceMin` | **两套口径都支持**：`priceMin/priceMax` 按整数元（与 URL、面板一致），`priceMinCents/priceMaxCents` 按分（与金额纪律一致）；`normalizeFilterValue` 自动换算 | 页面任选其一，推荐 URL 口径（元） |
| F-A6 | `docs/08` §5.5 `getProductDetail` | E 推荐「在 getProduct 里追加字段」（风险最小） | 已按推荐实现（`getProduct` 只追加），**同时**提供 `getProductDetail(id)` 别名（返回同构），两种写法都能用 | 无 |
| F-A7 | `docs/08` §4.2 #5 已选条件条 chip 结构 | E 说「chip 的 × 是 `<button>`」 | 实现为**整个 chip 是一个 `<button>`**（`data-action="remove-filter"`，命中区 44×44 由 `.chip` 的 `min-height` 保证），`×` 降级为 `aria-hidden` 装饰字形 | 键盘可达性与 44×44 触控目标同时满足；chip 键名与 `aria-label` 与 E 稿一致 |
| F-A8 | 类名 `.rating-summary__link` | E 未规定评分行可点击态的类名 | 用 `.rating-summary--action`（BEM 修饰符），未新增 `__link` 元素 | 无 |

---

## 8. 落地清单（G / H 直接照抄的调用方式）

### 8.1 G（分类页 / 详情页 / 搜索结果页）

```js
// 分类页：URL query → 筛选值 → 请求 → 渲染
const value = filterValueFromQuery(query);                 // {brands,price,minCents,maxCents,tags}
const res = await api.getProducts({
  categoryId, q, sort: query.sort,
  brands: value.brands, price: value.price,
  priceMinCents: value.minCents, priceMaxCents: value.maxCents,
  tags: value.tags, page: query.page, pageSize: CATALOG_PAGE_SIZE,
});
res.data.facets;      // → filterPanel.render({ facets: res.data.facets, value, mode, resultCount: res.data.total })
res.data.total;       // 「共 N 件商品」/「筛选后共 N 件商品」
res.data.pageCount;   // → pagination.render({ page: res.data.page, pageCount, total, onPage })
filterValueToQuery(value);                                 // → navigate('#/category/' + id + '?' + qs)
// 详情页
const d = (await api.getProduct(id)).data;                 // product / reviews / params / skuGroups / services / distribution
skuSelector.render({ groups: d.skuGroups, selected, onChange });
resolveSkuSelection(d.product, selected);                  // → {priceCents, originPriceCents, stock, soldOut}
qtyStepper.render({ value: 1, max: Math.min(99, sku.stock), onChange });
tabs.render({ items: [...], value: query.tab || 'detail', panelIdPrefix: 'p' + id });
specTable.render({ rows: d.params });
reviewList.render({ reviews: d.reviews, total: d.product.reviewCount, distribution: d.distribution });
```

### 8.2 H（购物车 / 订单 / 个人中心）

```js
// 购物车
const { lines, totals } = (await api.getCart()).data;
const { valid, invalid } = classifyCartLines(lines, new Map(products.map(p => [p.id, p])));
const groups = groupByShop(valid);                          // → shopGroup.renderSection({...group, children})
qtyStepper.render({ value: line.qty, min: 1, max: Math.min(99, stock), size: 'sm', onChange });
// 订单
const { orders, stats } = (await api.getOrders({ status })).data;
tabs.render({ items: ORDER_FILTERS.map(f => ({ key: f.key, label: f.label, count: orderBadgeCount(stats, f.key) })),
              value: status, action: 'filter-status', keyName: 'status', role: 'order-tabs' });
orderStatusTag.render({ status: order.status });             // 文案自动取 ORDER_STATUS_LABEL
const r = await api.updateOrderStatus({ orderId, action });  // 'pay' | 'cancel' | 'confirm'
if (r.ok) { toast.success(r.data.toast); refresh(r.data.stats); } else { toast.error(r.error.message); }
// 个人中心
const level = memberLevelOf(stats.all);                      // → 「周末买手 Lv.2 · 累计 2 单」
ORDER_SHORTCUTS.forEach(s => orderBadgeCount(stats, s.key)); // 0 时隐藏角标
```

---

## 9. 自测证据（F 交付时实跑）

| 项目 | 命令 | 结果 |
|---|---|---|
| 断言套件 | `node tools/validate.mjs` | **全部通过：161 项断言，0 失败**（exit 0）；既有 116 项一字未改 |
| 对抗性套件 | `node tools/qa-extra.mjs` | **107 项全部通过，0 失败**（exit 0），含 K1/K2/K4 对我改动的静态检查 |
| 组件渲染 | Headless Chrome（1280 / 390）+ 临时探针 `.build/f-components.html`（交付前已删除） | 15 个组件全部渲染；`.qty-stepper` 实测 **138×46px**、`display:inline-flex`、`flex-direction:row`（A14） |
| 360px 红线 | 360px 容器内测量 8 个关键组件 | 全部 `scrollWidth === 360`，容器无横向溢出；无 `undefined / NaN / [object Object]` 脏文本 |
| 截图 | `.qa/f-components-desktop.png`、`.qa/f-components-mobile.png` | 桌面 / 移动（筛选抽屉打开、body 滚动锁定）双端视觉已复核 |

**文档结束**。本文件是 G / H 的唯一接口依据；实现中若与本文不符，请先改本文再改代码，并同步告知 F。
