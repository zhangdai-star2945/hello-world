# 双休购物 · 架构说明书（02）

> 文档编号：02｜版本：v1.1（含 CR-01 变更）｜作者：S2 框架工程师｜工作区：`C:\shuangxiugou`
> 上游：`docs/00-master-workflow.md`（技术栈裁决 / 目录契约 / R1–R14 / RUL-01..08）、`docs/01-product-design.md`（产品口径）、
> `docs/05-change-requests.md`（**CR-01 已批准生效，效力高于 01 §3.5**）
> 下游：`docs/03-implementation-notes.md`（实现工程师 C）、`docs/04-qa-report.md`（质检员 D）
> 本文件是**模块契约、路由表、数据模型、状态机、响应式策略**的唯一口径。C 必须照此实现，**不得修改任何已导出函数的签名**；
> 确需变更时，先在 `docs/03-implementation-notes.md` 的「对上游产物的调整点」登记并说明影响面。

---

## 交接摘要（给下游）

1. **骨架已就绪**：零依赖原生 ES Modules 工程可运行——`node server.mjs` 起服务、`node tools/validate.mjs` **87 项断言全绿（退出码 0）**、13 条路由全部可达、12 个页面模块零报错渲染、6 个组件与 8 个 core 纯逻辑模块契约冻结。
2. **已真正实现的部分**（C 只需完善细节，不要重写结构）：hash 路由（path 参数 + query + 守卫链 + 回跳白名单）、store 订阅/局部重渲染、mock-api 全部接口与自动种子化、storage 内存降级、Toast/Modal/Field/商品卡组件、首页搜索引擎模式（搜索区 + 双榜日/周切换 + 事件聚合）、搜索结果页（召回/打分/排序/高亮/空结果兜底）、分类页、商品详情、购物车（整数分合计 + 结算 Modal + 下单）、订单页、个人中心、账号安全（6 项账号操作 Modal）。
3. **留给 C 的页面优先级**：**P0** = 登录页 `login.js`（双 Tab + 验证码倒计时 + 密码通道锁定）、注册页 `register.js`（协议勾选 + 已注册拦截）、引导页 `onboarding.js`（4 步 + 跳过 + 完成页摘要）；**P1** = 找回密码 `forgot-password.js`（3 步 + 成功页展示密码提醒）、账号安全 Modal 细节（换绑邮箱验证码倒计时、注销三步校验）、首页/搜索页的 chips 与榜单交互打磨；**P2** = 商品详情规格联动价格、订单「再次购买」计数提示、404 协议说明。
4. **C 最容易踩的 5 个坑**：
   - **① 首登强制引导（RUL-06）**：`profileCompleted === false` 时除 `#/login`、`#/not-found` 外一切路由必须回 `#/onboarding`。守卫在 `router.js#resolve()` 已实现，页面**不要**自己再写跳转逻辑，否则会出现重定向竞争。
   - **② 金额一律整数分（RUL-05）**：任何地方都不许写 `price * qty / 100` 后再相加；合计必须走 `calcCartTotals()`，展示必须走 `formatCents()`。D 会专项对抗浮点误差。
   - **③ 验证码倒计时基于时间戳**：剩余秒数由 `sxg:code:{scene}:{phone}` 里的 `sentAt` 计算（`resendRemainingSeconds`），刷新页面不得重置；「5 分钟过期」与「5 次错误作废」是**两条独立失效路径**。
   - **④ redirect 回跳必须走白名单**：只能调用 `router.redirectBack(raw)` 或 `sanitizeRedirect()`，不要自己拼 `#/login?redirect=`；否则开放重定向与引导绕过会被 D 判 P0。
   - **⑤ 组件与页面的调用约定**：`render(params, ctx) -> HTMLElement`、`mount(el, params, ctx) -> cleanup()`；`mount` 返回的函数必须清理 `setInterval` 与事件监听，否则路由切换后计时器泄漏（CR-01 的榜单/倒计时/历史 chips 都涉及）。
5. **契约稳定性**：`core/*` 与 `api/*` 顶层不访问 `window/document`，可被 Node 直接 import —— 这是 `tools/validate.mjs` 能断言 R2/R4/R5/R6/R7 与 CR-01 检索/榜单的前提，C 不要破坏。
6. **CR-01 未定稿项**：`docs/01b-cr01-search-design.md`（S1′ 增量设计）在本阶段尚不存在，`core/search.js` 的**打分微调与短词相似度阈值**按「不降级 CR-01 §四」原则实现，精确口径待 S1′ 确认后由 C 微调（见「对上游产物的调整点」第 7、8、9 条）。

---

## 对上游产物的调整点

> 对应 00 号文档 §五·4「不改他人产物结构，需变更先在文档登记」。以下逐条给出**与上游不一致或需补充之处**、理由与影响面。

### A. 相对 `docs/01-product-design.md`

| # | 调整点 | 理由 | 影响面 |
|---|---|---|---|
| A1 | **新增 `src/js/core/dom.js`**（`h/qs/qsa/on/delegate/clear/cls/svgIcon/focusFirst`） | 12 个页面 + 6 个组件都要构建 DOM，若无统一工厂会产生大量重复代码与不一致的 `data-*` 写法；该模块纯函数、顶层不碰 `document`（仅在函数体内特性检测），可被 Node import | 00 §二目录契约的 `core/` 列表增 1 个文件；C 只能用它的导出构建 DOM，不得另建同类工具 |
| A2 | 商品种子 **12 → 18 条**、分类 **4 → 6 条**（新增 `cat-digital` 数码家电、`cat-sport` 运动户外，商品新增 `p-2001..p-2006`，含**无线蓝牙耳机 / 护眼台灯 / 机械键盘 / 充电宝 / 跑步鞋 / 保温杯**） | CR-01 验收点 CR01-2/CR01-3 要求「耳机」必须能召回，而 01 §6.7 的 12 条商品全是生鲜/粮油/零食/家清，无任何可召回目标 | `sxg:products`/`sxg:categories` 种子内容变化；`tools/validate.mjs` 中商品/分类数量断言同步为 18/6；01 §6.7 的 12 条**原样保留且顺序不变**，仅追加 |
| A3 | 商品模型**新增 `brand` 与 `keywords[]`** 两个字段（原 12 条由 `withSearchFields()` 按标题/标签自动推导，新 6 条显式给出） | CR-01 §四·3 要求召回字段包含 `brand`、`keywords`，而 01 §6.2 的商品模型没有这两个字段 | `sxg:products` 结构扩展（向后兼容，缺字段时自动补全）；商品卡/详情页可选择展示 brand |
| A4 | **§3.9 示例订单合计勘误**：`SO202405180001` 文档写「合计 ¥146.80」，按 §6.7 单价复算 = 五常大米 6900×1 + 抽纸 3990×2 = **14880 分 = ¥148.80**（差 ¥2.00） | 文档内部算术不一致 | 本骨架的订单合计**一律由行快照实时计算**（`calcCartTotals`），示例订单取 ¥148.80；D 若按 01 §3.9 数字断言会看到 ¥148.80，属预期 |
| A5 | **§10 验收清单 #20 勘误**：「p-1001×3 + p-1003×7 + p-1012×3 合计 ¥445.20」按 §6.7 单价复算 = 29700 + 9030 + 5970 = **44700 分 = ¥447.00**；且同条「取消勾选 p-1003 后 ¥356.70」自身可验证（447.00 − 90.30 = 356.70） | 文档内部算术不一致（差额 ¥1.80） | `tools/validate.mjs` 断言取 **¥447.00 / ¥356.70**；购物车展示以整数分复算为准 |
| A6 | **§6.7 促销件数勘误**：文字写「参加促销 8 件（promo-sat 4 件、promo-sun 4 件）」，但同表 `dealId` 列与 §6.3 `productIds` 均为 **4 + 5 = 9 件** | 表内自相矛盾 | 促销归属以**逐商品 `dealId` 为准（9 件）**；首页特惠区在 CR-01 下已不再渲染（见 A7），影响面仅剩商品详情/分类页的「周末特惠」标签 |
| A7 | **首页改为搜索引擎模式（CR-01）**：`home.js` 重写为「搜索区 + 高频搜索榜 + 高频成交榜」，**移除**欢迎区倒计时、周末特惠专区、服务承诺条、分类快捷入口、为你推荐网格 | CR-01 §三明确禁止 Banner / 秒杀倒计时 / 分类宫格 | 01 §3.5 作废；`core/domain.js` 的 `weekendTheme/formatCountdown/deliveryPromiseText` **保留**（个人中心「我的周末」卡片、商品详情配送承诺仍在用）；`pages.css` 中 `.hero/.promise/.shortcuts` 样式保留为兼容（当前无页面渲染） |
| A8 | **新增路由 `#/search`** 与页面文件 `src/js/pages/search.js`（公开路由，无需登录） | CR-01 §六 | 路由表 12 → 13 条；TabBar 不变（搜索不是 Tab，从首页/顶栏搜索框进入）；`#view` 的 class 为 `page--search` |
| A9 | 404 页的协议说明改为**按 `?doc=terms|privacy` 参数**渲染（`#/not-found?doc=terms`） | 01 §3.12 要求「页脚与注册页的协议链接点击后进入本页并追加固定文案」，但未定义如何区分正常 404 与协议链接 | 注册页与页脚链接均带 `?doc=`；无参数时不显示该段落 |
| A10 | `router.navigate(hash, { replace: true })` 承担 01 §2.1 的「页面内二次跳转用 `location.replace` 语义」 | 01 只给了语义、未给 API | 登录 Tab 切换、引导步进、找回密码步进、排序切换均已用 `replace`；浏览器历史不会被中间态污染 |
| A11 | **契约补充说明**：`resetPassword()`/注册等接口**先校验验证码再校验新密码**，因此「新密码不合规」的一次失败会消耗掉该验证码（需重新获取） | 接口实现顺序的必然结果，01 §3.3 未说明 | 建议 C 在调用接口前先跑本地 `validatePassword()`（`tools/validate.mjs` 的 R9 用例已覆盖该行为）；若 S1 后续要求「失败不消耗验证码」，需改接口顺序并同步本表 |
| A12 | 新增测试缝合口 `mock-api.setNetworkDelay(min,max)` | 端到端断言若每次等待 200–600ms，87 项断言会跑到分钟级 | **默认仍是 200–600ms 随机延迟**，仅 `tools/validate.mjs` 调用时置 0–1ms；C 不得在页面代码中调用它 |

### B. 相对 `docs/05-change-requests.md`（CR-01）

| # | 调整点 | 理由 | 影响面 |
|---|---|---|---|
| B1 | **相似度阈值按词长自适应**：`≤2 字` 中文词阈值 0.5，其余 0.6；分值区间仍为 50–70 | CR-01 §四·4 写死 0.6，但同一文档验收点 CR01-3 要求「耳击 → 耳机」可召回；2 字词 1 个错字的归一化相似度恒为 **0.5 < 0.6**，两条自相矛盾 | `core/search.js#fuzzyThresholdFor()`；D 的 CR01-3 用例可复现；精确阈值待 S1′ 确认 |
| B2 | **「分词部分命中 40–75」只在没有更强字段命中时生效**（`best < 40`）；同理模糊兜底只在 `best < 50` 时生效 | CR-01 §四·4 说「取各字段最高分」，但按字面实现会让 `brand` 命中（60）被部分命中（75）反超，打分表形同虚设 | `core/search.js#scoreProduct()`；结果排序仍严格按匹配分降序 |
| B3 | **字段命名双兼容**：CR-01 用 `name/brand/category/keywords/description`，01 §6.2 用 `title/categoryId/tags/desc`；`fieldsOf()` 同时读两套命名 | 两文档字段名不一致，且 01 §6 内容模型仍被购物/订单链路复用 | `core/search.js#fieldsOf()`；种子商品按 01 §6.2 存储 + 补 `brand/keywords`（见 A3） |
| B4 | 榜单窗口口径取「**滚动窗口**」：日榜 = 最近 24h，周榜 = 最近 7 天（`Date.now()` 起算），非自然日/自然周 | CR-01 §五给出两种可能并要求「两者结果不同」；滚动窗口跨零点不重置，更适合演示与断言 | `core/ranking.js#windowRange()` 中 `WINDOW_MS` 常量即唯一开关，S1′ 若改为自然日只需改此处 |
| B5 | 「热门搜索词」由 `topKeywords(events,'week')` 聚合（取最近 7 天），历史词仅存本机 `sxg:search-history`（最多 8 条） | CR-01 §三要求 chips，但未定义热门词来源与历史存储 | 首页/搜索页 chips 数据源；清空历史只清本机历史，不影响榜单 |
| B6 | `searchProducts()` 的**结果卡片**新增「匹配度」标签与 `<mark>` 高亮区间渲染 | CR-01 §四·7/8 要求高亮与匹配度信息，但未规定渲染细节 | `pages/search.js` + `pages.css` 的 `.result-card`；匹配度以 `data-role="match-score"` 暴露给 D |
| B7 | 未实现 `description` 字段的独立召回权重上限（沿用 30 分）与「品牌词库」，全部关键词来自商品自身字段 | 本阶段无外部词典与品牌库，避免引入依赖 | S1′ 若要求品牌词库，需新增纯数据文件并在 `buildDictionary()` 合并 |

---

## 1. 架构总览

```
                         ┌──────────────────────────────────────────────┐
   浏览器 (手机 / 桌面)   │  index.html（唯一入口，语义化骨架）           │
                         │  ├─ a.skip-link                              │
                         │  ├─ #app-header   ← header.js 渲染（移动/桌面互斥）│
                         │  ├─ main#view     ← 路由挂载点（页面内容）     │
                         │  ├─ #app-footer   ← 桌面端页脚（CSS 控制显示） │
                         │  ├─ #tabbar-root  ← tabbar.js 渲染（<1024px）  │
                         │  ├─ #toast-root   ← toast.js（跨页面不重建）   │
                         │  └─ #modal-root   ← modal.js（跨页面不重建）   │
                         └───────────────┬──────────────────────────────┘
                                         │ <script type="module" src="./src/js/main.js">
                                         ▼
   ┌──────────────────────────────────────────────────────────────────────────────┐
   │ main.js  引导层：bootstrap 种子化 → 恢复会话 → 挂载壳 → 注册 13 条路由 → start │
   └───────┬───────────────────────────┬──────────────────────────┬───────────────┘
           │                           │                          │
           ▼                           ▼                          ▼
   ┌───────────────┐          ┌────────────────┐         ┌──────────────────┐
   │ router.js     │◀────────▶│ store.js       │◀───────▶│ components/*     │
   │ 解析/守卫/回跳 │  session │ 会话/购物车/UI  │  订阅   │ header tabbar    │
   │ 标题/滚动/焦点 │  cart/ui │ 局部重渲染      │         │ toast modal      │
   └───────┬───────┘          └────────┬───────┘         │ field product-card│
           │ 动态 import()              │                 └──────────────────┘
           ▼                            ▼
   ┌──────────────────────────────────────────────────────────────────────────────┐
   │ pages/*（12 个页面模块，统一 render(params, ctx) / mount(el, params, ctx)）    │
   │ home(搜索引擎) search login register onboarding forgot-password category      │
   │ product-detail cart orders profile settings-security not-found               │
   └───────────────────────────────┬──────────────────────────────────────────────┘
                                   ▼
   ┌──────────────────────────────────────────────────────────────────────────────┐
   │ api/mock-api.js  假后端：账号 / 验证码 / 商品 / 购物车 / 订单 / 事件 / 榜单     │
   │ api/storage.js   存储门面：命名空间 + JSON 容错 + 内存降级                     │
   └───────────────────────────────┬──────────────────────────────────────────────┘
                                   ▼
   ┌──────────────────────────────────────────────────────────────────────────────┐
   │ core/*  ★纯 ESM（顶层不碰 window/document，Node 可直接 import）               │
   │ constants  validators  security  domain  money  dom  search  ranking         │
   └──────────────────────────────────────────────────────────────────────────────┘
                                   ▲
                                   │ import（断言 R2/R4/R5/R6/R7 + CR-01 检索/榜单）
                          tools/validate.mjs（零依赖，退出码 0/1）
```

**数据流（一次搜索）**：
`首页输入 → router.navigate('#/search?q=…') → pages/search.js#mount() → api.searchProducts(q)`
`→ core/search.js（归一化 → 分词 → 召回 → 打分 → 排序）→ 渲染结果卡（<mark> 高亮）`
`→ api.recordSearchEvent()（写 sxg:search-events）→ 下次首页 getHomeRanking() 聚合出新高频搜索榜`。

---

## 2. 分层职责

| 层 | 文件 | 职责 | 禁止事项 |
|---|---|---|---|
| 引导 | `main.js` | 种子化、恢复会话、挂载导航壳、注册路由表、启动路由、全局错误兜底、跨标签页同步 | 不写业务规则；不直接操作 `sxg:` 键 |
| 路由 | `router.js` | hash 解析（path 参数 + query）、守卫链、回跳白名单、标题/滚动/焦点、页面模块动态加载与清理 | 不访问存储；不实现页面逻辑 |
| 状态 | `store.js` | 会话 / 用户 / 购物车 / 订单统计 / UI 标志；订阅发布 + `select()` 局部重渲染；跨标签页 `storage` 事件 | 不直接 `localStorage.setItem`（走 api/storage） |
| 组件 | `components/*` | 无业务的可复用 UI：导航壳、TabBar、Toast、Modal、字段、商品卡、强度条、步进器 | 不发请求；不读存储；只通过回调与外部交互 |
| 页面 | `pages/*` | 组装区块、绑定交互、调用 api、处理加载/空/错误/成功态 | 不新增全局状态；不改动 core 签名 |
| 假后端 | `api/mock-api.js` | 全部业务接口、种子化、事件写入、榜单聚合、统一 `{ok,data,error}` + 200–600ms 延迟 | 顶层不得访问 `window/document`；不下发 `passwordHash` 与密保答案 |
| 存储 | `api/storage.js` | 命名空间前缀、JSON 容错、非法数据清理、不可用时降级内存 | 不做业务判断 |
| 纯逻辑 | `core/*` | 常量文案、校验、安全/哈希、状态机、金额、DOM 工厂、检索、榜单 | **顶层禁止访问 window/document/localStorage**；不得 import `api/` 或 `pages/` |
| 样式 | `styles/*` | 令牌 → 基础 → 布局 → 组件 → 页面 → 响应式，层序不可调换 | 不写 JS 依赖的选择器；不使用 `max-width` 媒体查询 |

---

## 3. 模块契约（C 必须照此实现，不得改签名）

> 约定：所有校验函数统一返回 `{ ok: boolean, code: string, message: string }`；
> 所有接口统一返回 `{ ok: boolean, data: any|null, error: { code, message, field?, data? }|null }`；
> 所有页面模块统一导出 `render(params, ctx) -> HTMLElement` 与 `mount(el, params, ctx) -> cleanup()|void`。

### 3.1 `src/js/core/constants.js`

| 导出 | 类型 | 说明 |
|---|---|---|
| `APP_NAME / APP_VERSION / APP_TAGLINE / SCHEMA_VERSION / MOCK_DEV_MODE` | string/number/bool | `SCHEMA_VERSION = 1`；`MOCK_DEV_MODE = true`（开发模式验证码提示条） |
| `ROUTE_NAMES` | object | 路由名枚举 |
| `ROUTE_TABLE` | RouteDef[] | 13 条路由（见 §4），字段 `{ name, pageId, path, altPaths?, file, title, requiresAuth, guestOnly }` |
| `PROFILE_GUARD_EXEMPT` | string[] | `['login','notFound']`（RUL-06 唯一放行） |
| `PROTECTED_ROUTES` | string[] | `['cart','orders','profile','security']` |
| `REDIRECT_BLOCKLIST / REDIRECT_MAX_LENGTH` | string[]/number | RUL-07 黑名单前缀与 200 长度上限 |
| `TABBAR_ITEMS / TABBAR_ROOT_ROUTES` | object[]/string[] | TabBar 五项与「不显示返回箭头」的根页面 |
| `STORAGE_PREFIX / STORAGE_KEYS / storageKey` | string/object/object | 存储键与 `{cart,orders,code,lock}(id)` 生成器 |
| `CODE_SCENES / CODE_SCENE_LABELS / CODE_RULES` | object | 四场景；`{LENGTH:6, TTL_MS:300000, RESEND_MS:60000, MAX_ATTEMPTS:5, DAILY_LIMIT:10}` |
| `SESSION_RULES / LOCK_RULES` | object | 30 天 / 2 小时；5 次 / 15 分钟 |
| `ORDER_STATUS / ORDER_STATUS_LABEL / ORDER_STATUS_TONE / ORDER_FILTERS` | object | 订单状态、中文标签、语义色、5 个筛选 Tab |
| `PROFILE_ITEMS / ONBOARDING_STEPS / ONBOARDING_TOTAL_STEPS` | object | 资料完善度 4 项与引导 4 步 |
| `REMIND_TYPES / SECURITY_QUESTIONS` | object/string[] | 密码提醒二选一；5 个预设密保问题（顺序不可变） |
| `SORT_OPTIONS / SEARCH_SORTS / SEARCH_LIMITS` | object[]/object | 分类页排序；CR-01 结果页排序 `relevance/price-asc/price-desc/sales`；`{HISTORY_MAX:8,HOT_MAX:8,QUERY_MAX:40,EVENT_KEEP:500,MIN_SCORE:1,FALLBACK_SCORE:30}` |
| `RANKING_KINDS / RANKING_KIND_LABELS / RANKING_WINDOWS / RANKING_WINDOW_LABELS / RANKING_WINDOW_OPTIONS / RANKING_LIMIT` | object | CR-01 榜单类型与窗口；`RANKING_LIMIT = 10` |
| `WEEKEND_THEMES / DELIVERY / DEFAULT_RECEIVER / PAYMENT_NOTICE / PAYMENT_TOAST / AFTER_SALE_NOTICE` | object/string | 双休日历文案、配送承诺、结算默认收货信息、支付口径文案 |
| `LIMITS` | object | `{QTY_MIN:1,QTY_MAX:99,SEARCH_MAX:20,CART_BADGE_MAX:99,TOAST_MS:3000,TOAST_MIN_MS:2000,TOAST_MAX_MS:5000}` |
| `ERROR_CODES` | object | 60+ 错误码（`PHONE_EXISTS / CODE_INVALIDATED / NICKNAME_TAKEN / ACCOUNT_LOCKED / …`） |
| `MESSAGES` | object | 全部中文文案原文（含 `common/phone/code/nickname/password/email/hint/security/search/ranking/…` 分组） |
| `FIELD_LABELS / MASK` | object | 字段中文标签；脱敏模板 |

### 3.2 `src/js/core/validators.js`

```js
formatMessage(template, vars) -> string          // '{n}' 占位替换
trimValue(value) -> string
normalizePhone(input) -> string                   // 只留数字 + 截断 11 位
isValidPhoneFormat(value) -> boolean              // /^1[3-9]\d{9}$/
validatePhone(value) -> Result
phoneExistsResult() / phoneNotRegisteredResult() -> Result
normalizeSmsCode(input) -> string
isValidSmsCodeFormat(value) -> boolean
validateSmsCode(value) -> Result
isValidNickname(value) -> boolean
validateNickname(value) -> Result                 // 空 / 纯下划线 / 2–16 字符三类文案
WEAK_PASSWORDS / PASSWORD_ALLOWED_CHARS
isWeakPassword / hasUppercase / hasLowercase / hasDigit / hasSpecial
validatePassword(value) -> Result                 // 空 → 长度 → 非法字符 → 字符类型 → 弱口令
validateOldPassword(value) -> Result
validateConfirmPassword(password, confirmPassword) -> Result
EMAIL_MAX_LENGTH / EMAIL_PATTERN / isValidEmail(value) -> boolean
validateEmail(value, { required = false }) -> Result
validatePasswordHintText(value) -> Result
validateSecurityQuestion(value) -> Result
validateSecurityAnswer(value) -> Result
validatePasswordReminder({ type, hintText, question, answer }) -> Result
validateAgreeTerms(value) -> Result
validateDeleteConfirmWord(value) -> Result
validateReceiverName / validateReceiverPhone / validateReceiverAddress(value) -> Result
validateSearchKeyword(value) -> Result
validateQuantity(value, { max = 99, stock = null }) -> Result
isSafeRedirect(raw) -> boolean
sanitizeRedirect(raw, fallback = '#/') -> string  // RUL-07
maskPhone(phone) -> string                        // 138****8000
maskEmail(email) -> string                        // x***@example.com
```

### 3.3 `src/js/core/security.js`

```js
randomCode(length = 6) -> string                  // 允许前导 0
randomToken(bytes = 16) -> string                 // 32 位十六进制
createSalt() -> string
simpleHash(input) -> string                       // 确定性，非加密用途
hashPassword(password, salt = createSalt()) -> 'sxh1$salt$hash'
verifyPassword(password, stored) -> boolean
passwordExtras(password) -> string[]              // 加分项 key 列表（最多 4）
hasSequentialRun(password) -> boolean             // aaa / 123 / 321
scorePassword(password) -> { level:'weak'|'medium'|'strong', label, help, extra, extras, hardOk, segments:1|2|3, code, message }
isWeakByBlacklist(password) -> boolean
```

### 3.4 `src/js/core/domain.js`

```js
// —— 用户生命周期 ——
USER_STAGES = { anonymous, pendingProfile, active }
createUser(overrides) -> User
isProfileCompleted(user) -> boolean               // 昵称 && 密码哈希
profileCompleteness(user) -> { items[4], completed, total:4, missing[], isComplete, nextStep:1|2|3|4|'done' }
nextOnboardingStep(user) -> 1|2|3|4|'done'
userStage(user) -> USER_STAGES.*
isLocked(user, now) -> boolean
lockRemainingMs(user, now) -> number
reduceUser(user, action) -> { user, stage, effects[], result: Result }
//   action: REGISTER / LOGIN_BY_CODE / LOGIN_BY_PASSWORD / PASSWORD_FAILED /
//           UPDATE_PROFILE / COMPLETE_ONBOARDING / RESET_PASSWORD / LOGOUT / DELETE_ACCOUNT
//   effects: SESSION_CREATE / NAVIGATE / TOAST / PROFILE_PERSIST / LOCK_PERSIST /
//            SESSION_KEEP / SESSION_CLEAR / USER_REMOVED / CART_CLEAR / ORDERS_CLEAR

// —— 验证码生命周期 ——
CODE_STATUS = { idle, active, expired, invalidated, used }
createCodeState(overrides) -> CodeState
codeStatus(state, now) -> CODE_STATUS.*
resendRemainingMs(state, now) -> number
resendRemainingSeconds(state, now) -> number      // 向上取整
codeButtonText(state, now) -> '获取验证码' | '{n}s 后重发' | '重新获取'
reduceCode(state, action, now) -> { state, result: Result, effects[] }
//   action: SEND{ code } / VERIFY{ code } / INVALIDATE

// —— 双休日历与订单（CR-01 后仍被个人中心/详情页复用） ——
thisSaturday(now) / thisSunday(now) / nextCountdownTarget(now) -> number
weekendTheme(now) -> { key, title, headline, targetTs }
formatCountdown(ms) -> 'HH:MM:SS'                 // 小时可超 24
deliveryPromiseText(now) -> '本周六 09:00–18:00 送达' | '本周日 …' | '下周六 …'
isDealActive(deal, now) / dealPhase(deal, now) -> boolean | 'active'|'upcoming'|'ended'
orderStatusLabel(status) -> string
buildOrderId(now, sequence) -> 'SO' + yyyyMMdd(UTC+8) + 4 位序列
```

### 3.5 `src/js/core/money.js`（RUL-05 / 01 §6.4）

```js
toCents(value) -> number                          // 归一整分（容忍字符串/浮点噪声）
calcLineTotalCents(line) -> number                // priceCents * qty
sumCents(lines) -> number                         // 元素可为数字（分）或购物车行
calcCartTotals(lines, { onlySelected = true }) -> {
  lineCount, selectedCount, itemCount, goodsCents, discountCents,
  shippingCents: 0, payableCents, hasSelection, selectedLines
}
formatCents(cents) -> '¥1,299.00'                 // 千分位 + 两位小数 + 符号前置
discountRateText(originPriceCents, priceCents) -> '6.3 折' | ''
```

**金额铁律**：`payableCents = goodsCents = Σ(priceCents × qty)`，`discountCents = Σ max(0, origin − price) × qty`，`shippingCents = 0`；
任何环节不得出现 `price * qty / 100` 后再相加；`formatCents` 只用于展示。

### 3.6 `src/js/core/dom.js`（S2 新增，见调整点 A1）

```js
h(tag, props?, ...children) -> HTMLElement        // props: class/dataset/style/html/text/onXxx/其它属性
append(parent, children) -> parent
frag(...children) -> DocumentFragment
qs(selector, root?) / qsa(selector, root?) -> Element | Element[]
on(target, type, handler, options?) -> off()      // 返回解绑函数
delegate(root, type, selector, handler) -> off()
clear(el) -> el
setText(el, text) -> el
toggleClass(el, name, force) -> el
cls(...args) -> string
svgIcon(pathData, { size, className, label }) -> SVGElement
focusFirst(root) -> Element|null
```

### 3.7 `src/js/core/search.js`（CR-01 R15，★纯逻辑）

```js
SEARCH_SCORES = { EXACT:100, NAME_CONTAINS:90, KEYWORD_EXACT:80, PARTIAL_MIN:40, PARTIAL_MAX:75,
                  BRAND_CATEGORY:60, DESCRIPTION:30, FUZZY_MIN:50, FUZZY_MAX:70, FUZZY_THRESHOLD:0.6 }
SEARCH_FIELDS = ['name','brand','category','tags','keywords','description']
toHalfWidth(text) -> string
normalizeQuery(query) -> string                   // trim → 全角转半角 → 小写 → 去标点 → 压缩空白
tokenize(query, dictionary?) -> string[]          // 2-gram 滑窗 + 词典词 + 英文数字切分（含完整查询串）
editDistance(a, b) -> number
similarity(a, b) -> 0..1
fuzzyThresholdFor(text) -> 0.5 | 0.6              // ≤2 字短词 0.5（见调整点 B1）
fieldsOf(product, categoryNames?) -> { name, brand, category, tags[], keywords[], description }
highlightRanges(text, tokens) -> [start,end][]    // 相邻区间自动合并
scoreProduct(product, tokens, { query, categoryNames, fields? }) -> { score, matchedField, matchedText, highlights }
sortItems(items, sort) -> items                   // relevance | price-asc | price-desc | sales
searchProducts(products, query, {
  categoryNames?, categoryId?, sort?, limit?, minScore?, dictionary?, now?
}) -> { query, normalized, tokens, items:[{product,score,matchedField,highlightRanges?}], total, tookMs, isEmpty }
buildDictionary(products) -> string[]
```

**排序口径（CR-01 §四·5）**：主序 匹配分降序 → 销量降序 → 成交热度（`product.dealHeat`，缺省 0）降序 → 价格升序 → `id` 字典序（保证稳定）。

### 3.8 `src/js/core/ranking.js`（CR-01 R16/R17，★纯逻辑）

```js
WINDOW_MS = { day: 86400000, week: 604800000 }
windowRange(windowKey, now) -> { key, label, durationMs, from, to }   // 非法窗口回退 'day'
eventsInWindow(events, windowKey, now) -> events[]
aggregateSearchEvents(events, products, { minScore? }) -> { counts: Map<productId, number>, keywordCounts: Map<string, number> }
aggregateDealEvents(events) -> { counts: Map<productId, number>, keywordCounts: Map }
rankBySearch(events, products, windowKey='day', limit=10, { now, minScore? }) -> RankRow[]
rankByDeal(events, products, windowKey='day', limit=10, { now }) -> RankRow[]
topKeywords(events, windowKey='week', limit=8, { now }) -> [{ keyword, count }]
getRanking(kind, events, products, windowKey, limit, options) -> RankRow[]
// RankRow = { rank, productId, product, metric, metricLabel }
```

**聚合规则**：搜索事件带 `productId` 直接计数；仅有 `keyword` 时取该词检索 Top1 归属（保证榜单与搜索口径一致，`minScore ≥ 40`）；
成交事件按 `qty` 累加；**已下架商品跳过且不占名次**；并列依次按 销量降序 → 价格升序 → `productId` 字典序。

### 3.9 `src/js/api/storage.js`

```js
createStore(kind /* 'local' | 'session' */, { prefix?, onDegrade? }) -> Store
local / session                                   // 两个单例门面
storage = { local, session, createStore, namespaced }

Store = {
  kind, persistent: boolean, degraded: boolean, degradeReason: string, writeFailed: number,
  subscribe(listener) -> off,
  get(key, fallback = null) -> any,               // 非法 JSON → 清理该键 + 降级内存 + 返回 fallback
  set(key, value) -> boolean,                     // 写失败（配额/禁用）→ 该键转内存，返回 false
  remove(key) -> true, has(key) -> boolean, keys() -> string[],
  clearNamespace() -> number,                     // 「清空演示数据」使用
  raw(key) -> string|null, useMemoryOnly() -> Store
}
```

**键名前缀**：所有键统一 `sxg:`（键已含前缀时不再重复拼接）。

### 3.10 `src/js/api/mock-api.js`

```js
// —— 基础设施 ——
bootstrap({ force? }) -> { seeded, catalog, users, events }   // 首次运行种子化（RUL-08 + CR-01 §五）
clearDemoData() -> Result                                     // 清空 sxg: 命名空间
setNetworkDelay(min, max)                                     // 仅测试用（见调整点 A12）
toPublicUser(user) -> PublicUser                              // 绝不含 passwordHash / 密保答案
validateReceiver(receiver) -> error|null
verifySmsCode(phone, scene, code) -> { ok, error, state }     // 同步，供内部复用

// —— 账号与验证码（全部 async，返回 { ok, data, error }） ——
sendSmsCode({ phone, scene }) -> { scene, phone, sentAt, expiresAt, resendAfterMs, remainingToday, devCode? }
getSmsCodeState({ phone, scene }) -> { exists, status, sentAt, expiresAt, attempts, remainingSeconds, devCode? }
register({ phone, code, agreeTerms }) -> { user, session, needOnboarding, effects }
loginByCode({ phone, code, remember }) -> { user, session, needOnboarding, effects }
loginByPassword({ phone, password, remember }) -> { user, session, needOnboarding, effects }
logout() -> { loggedOut } | getSession() / restoreSession() -> { session, user, expired }
getProfile() -> { user } | updateProfile(patch) -> { user, effects } | completeOnboarding() -> { user, effects }
changePassword({ oldPassword, newPassword, confirmPassword }) -> { user }
bindEmail({ email, code }) -> { user }
setPasswordReminder({ type, hintText } | { type:'question', question, answer }) -> { user }
resetPassword({ phone, code, newPassword, confirmPassword? }) -> { passwordHint, user }
deleteAccount({ confirmWord, acknowledged }) -> { removed, effects }
checkNicknameAvailable(nickname) -> boolean      // 同步
checkEmailAvailable(email) -> boolean            // 同步

// —— 商品 / 购物车 / 订单 ——
getCategories() -> Category[] | getProducts({ categoryId, q, sort }) -> { list, total, … } | getProduct(id) -> { product, related, deliveryText }
getDeals(now?) -> Deal[]（同步） | getHomeData() -> { categories, deals, activeDeal, dealProducts, recommend, deliveryText, weekendActive }
getCart() -> { lines, totals } | addToCart({ productId, specId, qty }) -> { lines, totals, added }
updateCartLine({ lineId, qty?, selected? }) -> { lines, totals } | setAllCartSelected(selected) -> { lines, totals }
removeCartLine(lineId) -> { lines, totals } | clearCart() -> { lines, totals }
getReceiver() / saveReceiver(receiver) -> { receiver }
createOrder({ receiver }) -> { order, lines, totals }        // 下单成功即写 dealEvents（R17）
getOrders({ status }) -> { orders, stats, status, savedCents } | getOrder(id) -> { order } | buyAgain(orderId) -> { added, skipped, lines, totals }

// —— CR-01：检索 / 事件 / 榜单 ——
searchProducts(query, { sort?, limit?, categoryId?, minScore? }) -> { …searchProducts() 结果, fallback, categoryNames }
recordSearchEvent({ keyword, productId?, resultCount? }) -> { recorded, event, history }
recordDealEvent({ productId, qty, unitPriceCents }) -> { recorded }
getRanking(kind, windowKey, limit) -> { kind, window, limit, rows, total, generatedAt }
getHomeRanking(windowKey, limit) -> { window, search: RankRow[], deal: RankRow[] }
getSearchSuggestions() -> { hot: [{keyword,count}], history: string[] }
clearSearchHistory() -> { history: [] }
writeSeedEvents(force) -> { seeded, searchEvents, dealEvents }

api = { …以上全部 }    // 默认导出与具名导出等价
```

**错误约定**：`error = { code: ERROR_CODES.*, message: '中文原文', field?: 字段名, data?: 附加信息 }`。
`field` 用于「内联到具体输入框」（01 §5.4），例如 `NICKNAME_TAKEN → field:'nickname'`；
`ACCOUNT_LOCKED` 额外给 `data.lockedUntil`，`CODE_RATE_LIMITED` 给 `data.remainingSeconds`。

### 3.11 `src/js/store.js`

```js
INITIAL_STATE = { ready, session, user, cart[], cartTotals{}, cartCount, orders[], orderStats{}, ui{ loading, route, sessionExpired, lastError } }
createStore(initialState?) -> Store        // 单例导出：export const store = createStore()
Store = {
  getState() -> state,
  setState(patch | (state) => partial) -> state,
  subscribe(listener) -> off,
  select(selector, callback, { immediate = true, always = false }) -> off,   // 局部重渲染
  async init() -> { seeded, session, user },                // 种子化 + 恢复会话 + 拉购物车
  setSession(session, user) / clearSession() / async logout(),
  isLoggedIn() / isProfileCompleted() / setUser(user),
  async refreshCart() / setCart(lines, totals) / cartBadgeText() / cartItemCount(),
  async refreshOrders(status) ,
  setRoute(pageParams) / setLoading(key, value) / isLoading(key) / setError(error),
  initCrossTab({ onLogin?, onLogout? }) -> off,             // 监听 window.storage
  storageMode() -> { local, session }                       // 'persistent' | 'memory'
}
```

### 3.12 `src/js/router.js`

```js
parseHash(hash) -> { raw, path, segments, name, id, query, hash }
matchPath(pattern, path) -> params|null                     // '/product/:id' × '/product/p-1001'
buildHash(name, params?, query?) -> '#/product/p-1001?tab=code'
createRouter(options?) -> Router                            // 单例导出：export const router = createRouter()
Router = {
  current: PageParams|null,
  configure({ routes, outlet, resolveSession, onGuard, onRendered, onError, document? }) -> Router,
  async start() -> PageParams, stop(),
  parse(hash) / match(path) / resolve(hash),
  href(name, params, query),
  navigate(hash, { replace = false }),
  replace(hash), back(fallback = '#/'), refresh(),
  redirectBack(rawRedirect, fallback = '#/') -> string       // RUL-07 白名单后跳转
  context() -> { router, navigate, replace, back, refresh }   // 传给页面的 ctx
}
```

**守卫链（`resolve()`，优先级从高到低，命中即终止）**

```
1. 未知路由                        → 渲染 page-404（保留原 hash，标题「页面不存在 · 双休购物」）
2. 已登录 && profileCompleted=false
   && 目标 ∉ {login, notFound, onboarding}  → replace 到 #/onboarding（RUL-06，不新增历史）
3. requiresAuth && 未登录          → replace 到 #/login?redirect=<encodeURIComponent(path+query)> + Toast「请先登录」
4. 已登录 && guestOnly             → replace 到 #/（资料未完成时 #/onboarding）
5. 其余                            → 正常渲染：设置 #view 的 class/data-page-id → 更新 document.title
                                     → window.scrollTo(0,0) → 焦点移到该页 <h1 tabindex="-1">
```

**页面模块加载**：`route.page = () => import('./pages/xxx.js')`（动态 import，避免循环依赖与首屏全量加载）；
渲染期间再次跳转时用 `renderToken` 丢弃过期渲染结果；上一页 `mount()` 返回的 cleanup 在切换前调用。

### 3.13 组件契约（`src/js/components/*`）

| 模块 | 导出 | 说明 |
|---|---|---|
| `header.js` | `render({ title, current, showBack, user, cartBadge, onBack, onNavigate, onSearch, onLogout }) -> HTMLElement`；`update(el, props)`；`bindAccountMenu(el) -> off`；`shouldShowBack(routeName)`；`routeTitle(routeName)` | 一次渲染出「移动端标题栏 + 桌面端顶部导航」两套，靠 `responsive.css` 互斥 |
| `tabbar.js` | `render({ current, cartBadge, onNavigate }) -> HTMLElement`；`update(el, props)`；`setCartBadge(el, text)`；`bindKeyboard(el) -> off` | 5 项固定；角标 = 未删除行数（>99 显示 `99+`）；`aria-current="page"`；左右方向键切换焦点 |
| `toast.js` | `mount(root)`；`show(message, { type='info', duration=3000, actionText?, onAction? }) -> el`；`hide()`；`success/info/error(message, opts)` | 同时最多 1 条（新覆盖旧）；`role="status"`（error 为 `alert`）；时长夹在 2–5s |
| `modal.js` | `mount(root)`；`open({ title, content, confirmText, cancelText, danger, size, hideCancel, confirmDisabled, onConfirm, onCancel, onClose, closeOnOverlay }) -> { el, body, close, setError, setLoading, setConfirmDisabled, confirmBtn, cancelBtn }`；`close()`；`confirm(opts) -> Promise<boolean>`；`isOpen()` | Esc 关闭、遮罩点击关闭、Tab 焦点陷阱、关闭后焦点回到触发元素；`onConfirm` 返回 `false` 时保持打开（用于内联校验失败） |
| `field.js` | `renderField(spec) -> HTMLElement`；`setFieldError(el, msg)`；`clearFieldError(el)`；`getControl/getFieldValue/setFieldValue/isFieldDisabled(el)`；`focusField(el)`；`renderFormError(msg, onRetry)`；`renderPasswordStrength()`；`updatePasswordStrength(el, password)`；`renderPasswordToggle(getInput)` | 结构固定：`.field[data-field]` → `label[for]` → `.field__control` → `.field__help#help-{name}` → `.field__error#err-{name}[data-error-for][aria-live=polite]`；控件带 `aria-describedby` |
| `product-card.js` | `render({ product, onAdd, onOpen, showAdd = true, compact = false }) -> HTMLElement`；`renderSkeleton()`；`renderGrid(products, { onAdd, onOpen, skeletonCount, role })` | `data-role="product-card"`、`data-product-id`、加购按钮 `data-action="add-to-cart"` |

### 3.14 页面模块契约

```js
// params（由 router 注入）
{
  name: 'product',            // 路由名
  pageId: 'page-product',     // 页面 ID（#view 的 class 为 page--product）
  path: '/product/p-1001',
  hash: '#/product/p-1001?x=1',
  params: { id: 'p-1001' },   // path 参数
  query: { tab: 'code' },     // hash query
  title: '… · 双休购物'
}
// ctx（由 main.js 注入）
{ router, navigate(hash, opts?), replace(hash), back(fallback?), refresh(), store, toast, modal, api }
```

**渲染约定**：`render()` 只返回一个内容根节点（`#view` 由路由管理）；每页**有且只有一个 `<h1>`**；
`mount()` 负责数据加载与事件绑定，**必须返回 cleanup 函数**（清理 `setInterval`/监听）；
页面内二次跳转（Tab/步进/排序）统一用 `navigate(hash, { replace: true })`。

---

## 4. 路由表

| # | hash | 页面文件（`src/js/pages/`） | 页面 ID（`#view` class） | 需登录 | 需完善资料 | 页面标题 | 备注 |
|---|---|---|---|---|---|---|---|
| 1 | `#/` | `home.js` | `page--home` | 否 | 是（未完成→引导） | 双休购物 · 周末集中采购 | **CR-01 搜索引擎式首页** |
| 2 | `#/search?q=&sort=` | `search.js` | `page--search` | 否 | 是（未完成→引导） | 搜索 · 双休购物 | **CR-01 新增**；`sort ∈ relevance\|price-asc\|price-desc\|sales` |
| 3 | `#/category`、`#/category/:id`、`#/category?q=` | `category.js` | `page--category` | 否 | 是 | 分类 · 双休购物 | RUL-01 新增文件 |
| 4 | `#/product/:id` | `product-detail.js` | `page--product` | 否（加购需登录） | 是 | `{商品名} · 双休购物`（运行时改写） | 商品不存在时整页错误态 |
| 5 | `#/cart` | `cart.js` | `page--cart` | **是** | 是 | 购物车 · 双休购物 | 守卫 3 |
| 6 | `#/orders?status=` | `orders.js` | `page--orders` | **是** | 是 | 我的订单 · 双休购物 | `status ∈ all\|pending\|paid\|shipped\|done` |
| 7 | `#/profile` | `profile.js` | `page--profile` | **是** | 是 | 个人中心 · 双休购物 | 守卫 3 |
| 8 | `#/settings/security` | `settings-security.js` | `page--security` | **是** | 是 | 账号安全 · 双休购物 | 守卫 3 |
| 9 | `#/login?tab=&redirect=&phone=` | `login.js` | `page--login` | 否（已登录→重定向） | **否（唯一豁免）** | 登录 · 双休购物 | RUL-03 单文件双 Tab |
| 10 | `#/register?phone=` | `register.js` | `page--register` | 否（已登录→重定向） | 是 | 注册 · 双休购物 | 注册后强制引导 |
| 11 | `#/forgot?step=&phone=` | `forgot-password.js` | `page--forgot` | 否 | 是 | 找回密码 · 双休购物 | 已登录也可访问 |
| 12 | `#/onboarding?step=` | `onboarding.js` | `page--onboarding` | **是** | 否（就是引导页） | 完善资料 · 双休购物 | 守卫 2 的落点 |
| 13 | `#/not-found`（及任何未知 hash） | `not-found.js` | `page--404` | 否 | **否（豁免）** | 页面不存在 · 双休购物 | 支持 `?doc=terms\|privacy` |

**TabBar 映射**：首页 `#/`、分类 `#/category`、购物车 `#/cart`（角标）、订单 `#/orders`、我的 `#/profile`。
**页面标题**：来自 `ROUTE_TABLE[].title`；商品详情页在 `mount()` 内按商品名改写 `document.title`。
**hash 解析**：`location.hash.slice(1)` → 第一个 `?` 切分 path 与 query → path 按 `/` 分段（第 1 段为路由名，第 2 段为 `:id`）→ query 用 `URLSearchParams` 解析并解码；空 hash 等价 `#/`。

---

## 5. 数据模型与 localStorage schema

**通用约定**：所有键前缀 `sxg:`；所有金额字段为**整数分**（`*Cents`）；所有时间为**毫秒时间戳**（number）；所有 id 为字符串。
`SCHEMA_VERSION = 1`（`core/constants.js`）。

| 键 | 结构 | 写入方 | 说明 |
|---|---|---|---|
| `sxg:meta` | `{ schemaVersion, seededAt, appVersion }` | `bootstrap()` | 迁移判定依据 |
| `sxg:users` | `User[]` | `bootstrap()` / 注册 / 资料更新 / 注销 | `User = { id, phone, nickname, email, passwordHash, passwordUpdatedAt, passwordHint, profileCompleted, createdAt, lastLoginAt, loginCount, passwordFailCount, lockedUntil }`；`passwordHint = { type:'text'\|'question', text, question, answer }`（`answer` 转小写，**绝不下发**） |
| `sxg:session` | `{ token, userId, remember, issuedAt, expiresAt }` | `loginByPassword/loginByCode/register` | **勾选记住我 → localStorage（30 天）**；未勾选 → sessionStorage（2 小时）。两处同名同结构 |
| `sxg:products` | `Product[]`（18 条） | `bootstrap()` | `Product = { id, title, subtitle, categoryId, brand, keywords[], priceCents, originPriceCents, sales, tags[], emoji, stock, specLabel, specs[{id,label,priceDeltaCents}], dealId, rating, desc[] }` |
| `sxg:categories` | `Category[]`（6 条） | `bootstrap()` | `{ id, name, emoji, desc, order }` |
| `sxg:deals` | `Deal[]`（2 条，静态部分） | `bootstrap()` | `startAt/endAt/countdownTarget` 由 `getDeals()` **按当前周动态计算**，不落盘 |
| `sxg:cart:{userId}` | `CartLine[]` | 购物车相关接口 | `lineId = {userId}:{productId}:{specId}`；`selected` 默认 `true`；含标题/价格**快照** |
| `sxg:orders:{userId}` | `Order[]` | `createOrder()` / 种子 | `Order = { id, userId, status, statusLabel, items[], itemsCount, totalCents, discountCents, deliveryText, receiver{name,phone,address}, createdAt, paidAt, seed? }` |
| `sxg:code:{scene}:{phone}` | `CodeState` | `sendSmsCode()` / `verifySmsCode()` | `{ scene, phone, code, status, sentAt, expiresAt, attempts, sendCount, lastSentAt, dailyCount, dayKey }`；**四场景互相独立** |
| `sxg:lock:{phone}` | 并入 User（`passwordFailCount/lockedUntil`） | 密码失败/成功 | 保留键名以兼容 01 §5.5 的表述，实际状态存在用户记录内 |
| `sxg:receiver` | `{ name, phone, address }` | `saveReceiver()` / 下单 | 下次结算默认预填 |
| `sxg:ui` | `{ lastRoute }` | `bootstrap()` | UI 记忆位 |
| `sxg:search-events` | `SearchEvent[]`（保留最近 500 条） | `recordSearchEvent()` / 种子 | `{ id, keyword, normalizedKeyword, productId\|null, resultCount, at }` |
| `sxg:deal-events` | `DealEvent[]`（保留最近 500 条） | `createOrder()` / `recordDealEvent()` / 种子 | `{ id, productId, qty, unitPriceCents, at }` |
| `sxg:search-history` | `string[]`（最多 8 条，去重前置） | `recordSearchEvent()` / `clearSearchHistory()` | **仅本机**，与榜单无关 |

**种子数据（首次运行自动写入，RUL-08 + CR-01 §五）**

- 6 个分类：`cat-fresh / cat-staple / cat-snack / cat-home / cat-digital / cat-sport`。
- 18 条商品：01 §6.7 的 12 条（原样）+ CR-01 追加 6 条（`p-2001` 无线蓝牙耳机、`p-2002` 护眼台灯、`p-2003` 机械键盘、`p-2004` 充电宝、`p-2005` 跑步鞋、`p-2006` 保温杯）。
- 2 个演示账号：`13800138000 / Sxg12345`（资料已完成、邮箱已绑、密码提醒=自定义提醒语、**含 2 条示例订单**）、`13900139000 / Sxg12345`（资料未完成）。
- 14 天事件种子（确定性生成，保证 **日榜 ≠ 周榜且都非空**）：当日窗口搜索榜首 `p-2001`（34 次）、成交榜首 `p-2005`（40 件）；第 2–7 天累计后周榜搜索/成交榜首均为 `p-1010`（抽纸）；第 8–14 天事件落在两个窗口之外，仅作历史。

**迁移策略**

1. `bootstrap()` 读取 `sxg:meta`；缺失或 `schemaVersion !== SCHEMA_VERSION` → 重写目录（分类/商品/促销）与事件种子；用户表缺失或版本变化时重写演示账号。
2. 仅目录缺失（如用户手动删了 `sxg:products`）时**只补目录，不动用户数据与订单**。
3. `storage.get()` 遇到非法 JSON → 删除该键、切内存、`console.warn`、返回兜底值，**其他键与页面不受影响**。
4. 未来版本升级：在 `bootstrap()` 内按 `fromVersion → toVersion` 逐级迁移，禁止直接清空用户数据；每次升级必须同步更新本表。

---

## 6. 状态机说明

### 6.1 用户生命周期（`core/domain.js#reduceUser`）

```
                    ┌────────────────────────────────────────────┐
                    │ anonymous（无会话）                          │
                    └───────┬───────────────────────┬────────────┘
             REGISTER（手机号+验证码+协议）       LOGIN_BY_CODE / LOGIN_BY_PASSWORD
                            │                       │
                            ▼                       ▼
               profileCompleted = false      ┌──────────────────────────┐
                    │                         │ 校验会话 expiresAt        │
                    │                         │ 过期 → SESSION_CLEAR      │
                    │                         │      + Toast「登录已过期」│
                    │                         └───────────┬──────────────┘
                    ▼                                     │
        ┌───────────────────────────┐                     │
        │ pendingProfile            │◀────────────────────┘
        │ （强制引导，RUL-06）       │   密码通道连续 5 次错误 → lockedUntil
        └───────┬───────────────────┘   （15 分钟；验证码通道不受影响）
                │ UPDATE_PROFILE(nickname)  → 仍 pendingProfile
                │ UPDATE_PROFILE(password)  → profileCompleted = true
                │ COMPLETE_ONBOARDING       → 写入 profileCompleted
                ▼
        ┌───────────────────────────┐   RESET_PASSWORD（找回密码，不改会话）
        │ active（可下单 / 可结算）  │◀──────────── SESSION_KEEP
        └───────┬───────────────────┘
                │ LOGOUT              → SESSION_CLEAR + 清内存购物车 → #/login
                │ DELETE_ACCOUNT      → USER_REMOVED + CART_CLEAR + ORDERS_CLEAR
                ▼                       + SESSION_CLEAR → #/login + Toast「账号已注销」
        ┌───────────────────────────┐
        │ anonymous（数据已按规则清理）│
        └───────────────────────────┘

副作用（effects）由 mock-api 落地：SESSION_CREATE / SESSION_CLEAR / SESSION_KEEP /
PROFILE_PERSIST / LOCK_PERSIST / NAVIGATE{ hash, replace } / TOAST{ type, message } /
USER_REMOVED / CART_CLEAR / ORDERS_CLEAR。
```

### 6.2 验证码生命周期（`core/domain.js#reduceCode`，01 §5.1）

```
idle ──SEND 成功──▶ active(sentAt, expiresAt = sentAt + 300s, attempts = 0)
active ──VERIFY 错误且 attempts+1 < 5──▶ active(attempts + 1)   → CODE_WRONG「还可尝试 {n} 次」
active ──第 5 次 VERIFY 错误──────────▶ invalidated            → CODE_INVALIDATED「已失效，请重新获取」
active ──now > expiresAt─────────────▶ expired                → CODE_EXPIRED「已过期，请重新获取」
active ──SEND（距上次 ≥ 60s）─────────▶ active（新码覆盖，attempts/sentAt 重置）
active ──VERIFY 成功─────────────────▶ used（一次性，同码复用 → CODE_INVALIDATED）
expired / invalidated / used ──SEND──▶ active

节流：距 lastSentAt < 60s → CODE_RATE_LIMITED「操作过于频繁，请 {n}s 后再试」（n 向上取整）
日限：同一手机号每日 10 次 → CODE_DAILY_LIMIT「今日验证码发送次数已达上限，请明天再试」
场景隔离：sxg:code:register|login|forgot|bind:{phone} 四套独立状态，互不影响
开发模式：SEND 返回 devCode → 页面渲染 data-role="dev-code-tip"（不自动填充）
```

### 6.3 路由守卫与回跳（`router.js#resolve`）

```
hash ─▶ parseHash ─▶ match(ROUTE_TABLE)
   ├─ 未匹配 ─────────────────────────▶ render not-found（保留原 hash）
   ├─ 会话.user.profileCompleted=false ─▶ replace #/onboarding        [RUL-06]
   │     （目标 ∈ {login, notFound, onboarding} 时放行）
   ├─ route.requiresAuth && 无会话 ────▶ replace #/login?redirect=<enc(path+query)> + Toast「请先登录」
   ├─ 有会话 && route.guestOnly ───────▶ replace #/ 或 #/onboarding
   └─ 其余 ───────────────────────────▶ render：class/title/scroll/focus + 调用页面 mount()

登录成功后回跳：redirect = sanitizeRedirect(raw, '#/')     [RUL-07]
  合法条件：① 以 '/' 开头 ② 不以 '//' 或 '/\' 开头 ③ 不以 /login|/register|/onboarding 开头 ④ 长度 ≤ 200
  资料未完成时忽略 redirect，先完成引导（完成页优先跳暂存的 pendingRedirect）
```

### 6.4 检索与榜单事件流（CR-01）

```
用户输入 ─▶ normalizeQuery ─▶ tokenize(2-gram + 词典)
        ─▶ 逐商品 scoreProduct（100/90/80/60/30 + 40–75 部分命中 + 50–70 模糊兜底）
        ─▶ sortItems（匹配分 ↓ → 销量 ↓ → 成交热度 ↓ → 价格 ↑）
        ─▶ 渲染结果卡（<mark> 高亮 + 匹配度标签）
        ─▶ recordSearchEvent({ keyword, productId: Top1, resultCount })  ──▶ sxg:search-events
                                                                              │
下单成功 ─▶ createOrder() ─▶ appendDealEvents(items) ──▶ sxg:deal-events ──────┤
                                                                              ▼
首页 getHomeRanking(window) ─▶ rankBySearch / rankByDeal（窗口过滤 → 计数 → 并列规则 → Top10）
                            ─▶ 日榜/周榜切换只改 windowKey，不重新造数
```

---

## 7. 响应式实现策略

**总原则**：同一 URL、同一套 HTML、同一套 JS，**只有 CSS 媒体查询**；不使用 UA 判断，不用 JS 读视口宽度做布局。

| 断点 | 导航 | 页面边距 | 容器 | 商品/结果网格 | 账号表单 | 首页双榜 | 正文/H1 |
|---|---|---|---|---|---|---|---|
| <480 | 顶部 56px 标题栏 + 底部 TabBar | 16px | 100% | 2 列 / 12px | 100% | 上下堆叠 | 14px / 20px |
| ≥480 | 同左 | 20px | 100% | 2 列 / 12px | 480px 居中 | 上下堆叠 | 14px / 20px |
| ≥768 | 同左（TabBar **保留**） | 24px | 100% | 3 列 / 16px | 480px 居中 | 上下堆叠 | 15px / 24px |
| ≥1024 | **顶部导航 64px，TabBar 隐藏** | 32px | 1080px | 4 列 / 16px | 440px 居中 | **左右双列** | 15px / 24px |
| ≥1280 | 同左 | 32px | **1200px** | 5 列（搜索结果 3 列） | 900px 登录分栏 | 左右双列 | 16px / 26px |

**实现位置**：`tokens.css` 只放令牌与断点注释；断点规则**全部**写在 `responsive.css`（4 条 `min-width`，移动优先，**不使用 max-width**）。
`layout.css` 负责容器/页头页脚/TabBar/栅格的移动端默认形态；`pages.css` 放页面专有块（含 CR-01 的 `.search-hero/.rank-*/.result-*`）。

**导航切换方式**：`header.js` 一次渲染出两套——`.app-header__bar`（移动标题栏）与 `.app-header__nav`（桌面顶部导航）；
`.tabbar` 与 `.app-header__nav` 用**同一条媒体查询**互斥（`@media (min-width:1024px)` 内 `.tabbar{display:none}`、`.app-header__nav{display:flex}`），
两份 UI 同时存在于 DOM，**不会出现 1023↔1024 之间的空档**；页脚同理（`≥1024` 才显示）。

**首页双形态**：`#view` 内 `.page__content.home[data-mode="search-engine"]` 为单列流；桌面端把 `.rank-grid` 改成两列，
搜索框 `max-width:640px` 居中——纯 CSS，无需第二套 DOM。购物车同理：底部结算栏（移动）与右侧 300px 摘要卡（桌面）**同时存在**，靠媒体查询互斥。

**横向溢出防御（01 §7.4）**：`*` 统一 `box-sizing`；`html,body` `max-width:100%`+`overflow-x:hidden` 兜底；
所有 `main/section/aside/nav/div` 加 `min-width:0`；长文本 `overflow-wrap:anywhere`；
横向滚动容器（chips / 排序条 / Tab 条）显式 `overflow-x:auto` + `scrollbar-width:none` 且父级 `min-width:0`；
图片/Emoji 容器 `width:100%`+`aspect-ratio`。**验收方法**：360/480/768/1024/1280 五档下 `document.documentElement.scrollWidth <= window.innerWidth`。

---

## 8. 启动与验证方式（实测命令与真实输出）

> 环境：Windows + PowerShell（`pwsh`）｜工作目录：`C:\shuangxiugou`｜Node 版本以 `node -v` 为准；零依赖，无需 `npm install`。

### 8.1 启动

```powershell
PS C:\shuangxiugou> node server.mjs
双休购物 · 静态服务器已启动（零依赖，无构建步骤）
  本机访问：http://127.0.0.1:5173/
  局域网访问：http://192.168.0.101:5173/
  局域网访问：http://172.30.160.1:5173/
  根目录：C:\shuangxiugou
  缓存策略：Cache-Control: no-store
  停止服务：Ctrl + C
```

- 端口：`process.env.PORT` 可覆盖（`$env:PORT=8080; node server.mjs`）；端口占用时打印中文提示并 `exit 1`。
- MIME：`.js/.mjs → text/javascript; charset=utf-8`、`.css → text/css`、`.html → text/html`、`.svg/.png/.ico/.woff2/.json` 均已映射。
- 回退策略：**无扩展名的未知路径 → index.html**（支持 `#/xxx` 深链接直接打开）；**带静态资源扩展名且文件不存在 → 404**（避免把 HTML 当模块返回，便于定位资源缺失）。
- 路径穿越防护：`%2e%2e` 解码后 `path.normalize` + `resolve` 归属校验，越界返回 403；越界相对路径（`../../server.mjs`）由 HTTP 解析层拒绝（400）。
- 结束进程：`Stop-Process -Id <PID> -Force`（本次自检结束时已执行，端口已释放）。

### 8.2 断言套件（`node tools/validate.mjs`）

```powershell
PS C:\shuangxiugou> node tools/validate.mjs
── R1 手机号（1[3-9]\d{9}） ────────────────────────────────────────
  ✓ 合法号码通过 / 空值 / 非法号码 / 输入过滤
── R2 验证码格式与生命周期（60s 节流 / 300s 过期 / 5 次作废 / 10 次每日上限）
  ✓ 发送成功 ttl=300s ／ 60s 内二次发送被拒并给出剩余秒数 ／ 倒计时三态 ／ 5 次作废 ／ 一次性 ／ 四场景独立
── R4 昵称（2–16 字符 / 中文字母数字下划线 / 拒绝纯下划线）        ✓ 3 项
── R5 密码（8–20 位含大小写+数字 / 弱口令 / 强度分级）            ✓ 7 项
── R6 邮箱（标准格式 / ≤64 / 无连续点 / 域名连字符）              ✓ 3 项
── R7 密码提醒（提醒语 10–50 / 密保问题 + 答案）                  ✓ 4 项
── R1/R2/R10 其他字段校验（协议 / 注销确认词 / 收货信息 / 数量）   ✓ 5 项
── RUL-05 金额（整数分，禁止浮点误差）                            ✓ 5 项
── RUL-07 redirect 回跳白名单                                     ✓ 3 项
── RUL-06 用户生命周期状态机                                      ✓ 7 项
── 双休日历 / 配送承诺 / 订单号                                   ✓ 4 项
── 路由表 ↔ 页面文件一致性（RUL-01 / RUL-04）                     ✓ 5 项
── mock-api 端到端（Node 环境 + 存储降级）                        ✓ 12 项
── CR-01 R15 文本模糊检索（归一化 / 分词 / 打分 / 排序 / 高亮）    ✓ 6 项
── CR-01 R16/R17 榜单聚合（窗口 / 名次 / 事件驱动）                ✓ 9 项

════════════════════════════════════════════════════════════════
全部通过：87 项断言，0 失败
════════════════════════════════════════════════════════════════
EXIT=0
```

**CR-01 相关断言摘录（真实通过项）**：
`✓ CR01-2 搜「耳机」→ 召回耳机类商品且榜首为无线蓝牙耳机`、
`✓ CR01-3 错别字「耳击」仍能召回耳机类商品（相似度兜底）`、
`✓ CR01-4 乱码「zzzzqqqq」→ 空结果但有相近商品兜底，不得空白`、
`✓ CR01-5 日榜与周榜内容不同且均非空（搜索榜 + 成交榜）`、
`✓ CR01-7 榜单由事件聚合：写入搜索事件后计数递增（非硬编码）`、
`✓ 成交事件：提交订单自动写入 dealEvents 并影响成交榜`。

### 8.3 HTTP 自检（服务后台运行 + Invoke-WebRequest）

```powershell
PS C:\shuangxiugou> $p = Start-Process node -ArgumentList 'server.mjs' -PassThru   # 或后台作业
PS C:\shuangxiugou> Invoke-WebRequest http://127.0.0.1:5173/ -UseBasicParsing | Select-Object StatusCode, @{n='CT';e={$_.Headers['Content-Type']}}

/                              200  CT=text/html; charset=utf-8         cache=no-store
/src/js/main.js                200  CT=text/javascript; charset=utf-8   cache=no-store
/src/js/pages/home.js          200  CT=text/javascript; charset=utf-8   cache=no-store
/src/js/pages/search.js        200  CT=text/javascript; charset=utf-8   cache=no-store
/src/js/pages/category.js      200  CT=text/javascript; charset=utf-8   cache=no-store
/src/js/core/search.js         200  CT=text/javascript; charset=utf-8   cache=no-store
/src/js/core/ranking.js        200  CT=text/javascript; charset=utf-8   cache=no-store
/src/styles/tokens.css         200  CT=text/css; charset=utf-8          cache=no-store
/src/styles/pages.css          200  CT=text/css; charset=utf-8          cache=no-store
/nonexistent-xyz               200  CT=text/html; charset=utf-8         cache=no-store   ← 回退 index.html
/src/js/nope.js                404（静态资源缺失，按设计返回 404）
```

**首页 HTML 关键片段自检**（全部 `True`）：`lang="zh-CN"`、`viewport-fit=cover`、`id="app"`、`id="view"`、
`type="module"`、`src/js/main.js`、`skip-link`、`boot-placeholder`、`toast-root`、`modal-root`。

**路径穿越探测（原始 TCP 请求，绕过客户端归一化）**：

```
/../../../../Windows/win.ini            => HTTP/1.1 200 OK    html=True   泄露win.ini=False   ← 归一化后落在根内，回退 index.html
/%2e%2e/%2e%2e/%2e%2e/Windows/win.ini   => HTTP/1.1 200 OK    html=True   泄露win.ini=False
../../server.mjs                        => HTTP/1.1 400 Bad Request            泄露win.ini=False
../../../../Windows/win.ini             => HTTP/1.1 400 Bad Request            泄露win.ini=False
/src/../../server.mjs                   => HTTP/1.1 200 OK    html=False  泄露win.ini=False   ← 归一化为根内 /server.mjs
```

结论：**任何请求都无法读到 `C:\shuangxiugou` 之外的文件**（越界路径要么被 HTTP 解析层拒绝、要么归一化后落回根内）。

### 8.4 结束服务（必做）

```powershell
PS C:\shuangxiugou> (Get-NetTCPConnection -LocalPort 5173 -State Listen).OwningProcess
24256
PS C:\shuangxiugou> Stop-Process -Id 24256 -Force
Stopping PID=24256
PORT 5173 FREE
```

### 8.5 复现整条自检的最短命令序列

```powershell
cd C:\shuangxiugou
node tools/validate.mjs                                     # 期望：全部通过：87 项断言，0 失败；$LASTEXITCODE = 0
$job = Start-Job { Set-Location C:\shuangxiugou; node server.mjs }
Start-Sleep -Seconds 2
Invoke-WebRequest http://127.0.0.1:5173/ -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest http://127.0.0.1:5173/src/js/main.js -UseBasicParsing | Select-Object StatusCode, @{n='CT';e={$_.Headers['Content-Type']}}
Invoke-WebRequest http://127.0.0.1:5173/nonexistent-xyz -UseBasicParsing | Select-Object StatusCode
Stop-Process -Id (Get-NetTCPConnection -LocalPort 5173 -State Listen).OwningProcess -Force
Remove-Job $job
```

---

## 9. 遗留缺口清单（交给 C）

> 标注：**P0** = 影响核心链路/验收点必须做；**P1** = 需求明确但体验未打磨；**P2** = 细节优化。
> 「已就绪」= 骨架已实现，C 只需按 01/CR-01 校验与微调，不要重写结构。

| 页面 | 已就绪 | 待实现（P0） | 待实现（P1） | 待实现（P2） |
|---|---|---|---|---|
| `login.js` | 双 Tab（`tab=code/password` 与 query 联动、保留已填手机号）、+86 前缀、手机号过滤、密码显示切换、记住我默认勾选、开发模式提示条容器、表单错误条 | **获取验证码链路**（校验 → `sendSmsCode` → 60s 倒计时按钮三态 → dev 提示条）；**提交登录**（`loginByCode`/`loginByPassword` → Toast「登录成功」→ 按 `needOnboarding` 与 `redirect` 回跳）；未注册号码内联「该手机号尚未注册，请先注册」+「去注册」；密码通道 5 次锁定态（禁用 + 「改用验证码登录」） | 提交时聚焦首个错误字段；`aria-busy` 与同表单控件禁用；网络失败表单级错误条 + 重试 | 密码通道「忘记密码？」带手机号跳转；焦点在 Tab 切换后移到该通道第一个输入框 |
| `register.js` | 返回箭头、标题区、手机号/验证码/协议三字段结构、去登录、协议链接跳 `#/not-found?doc=` | **注册提交**（协议校验 → `register` → 建会话 → 跳 `#/onboarding` + Toast「注册成功，先完善一下资料吧」）；已注册号码内联 + 主按钮临时改「去登录」；验证码倒计时复用 | 提交失败聚焦；协议未勾选时聚焦复选框并播报 | 手机号变更时清空验证码输入但不重置倒计时 |
| `onboarding.js` | 步骤指示器（4 段 + 文案）、强制说明条、四步 pane 结构、可跳过标签与按钮、完成页账号摘要 4 行、切换账号入口、上一步/跳过/下一步路由联动 | **四步保存**（`updateProfile({nickname})` / `{password,confirmPassword}` / `{email}` / `passwordHint`）；**唯一性冲突提示**；完成页 `completeOnboarding()` + 进入首页；`sxg:pendingRedirect` 优先回跳 | 推荐昵称胶囊点击填充 + 冲突时依次尝试下一个；切换提醒方式清空另一侧；保存中按钮 loading 与字段只读；`step` 缺省时按完善度自动定位 | 完成页「资料完善度 4/4」绿色徽标；「切换账号」Modal（`modal.confirm`）|
| `forgot-password.js` | 3 段步骤指示器、步骤 1/2/3 pane、成功页骨架（含 `.hint-card`）、返回登录、`step` 与 `phone` 联动 | **三步流转与接口**（`sendSmsCode({scene:'forgot'})` → `resetPassword` → 成功页展示 `passwordHint` 三种分支文案）；改 hash 跳步时回 step=1 + Toast「请先完成上一步」 | 刷新页面按 `getSmsCodeState` 恢复倒计时/失效提示；新密码强度条实时更新；已登录用户提示「当前登录状态保持有效」 | 步骤 1/2 返回箭头语义（上一步 / 回登录）|
| `home.js` **CR-01** | 品牌语、搜索框 + 按钮、热门词 chips、历史 chips（隐藏态）、双榜区块 + 日/周切换 + Top10 列表 + 前三徽标、骨架、榜单条目跳详情、事件聚合数据加载 | 热门词点击/清空历史的 Toast 反馈；搜索为空时不跳转（已实现，需补文案校验） | 历史 chips 去重与最多 8 条（后端已保证，前端补 UI 反馈）；榜单空态文案 | 移动端 chips 横滚体验、`prefers-reduced-motion` 下的骨架处理 |
| `search.js` **CR-01** | 关键词回显、搜索框二次检索、命中数/耗时、4 种排序（写入 URL）、结果卡（图/名/价/原价/销量/标签/匹配度）、`<mark>` 高亮、无结果兜底（相近商品 + 热门词）、加购守卫 | 排序切换后重新检索（已实现，需补 loading 骨架）；`recordSearchEvent` 去重（同一次输入不要写两条） | 结果为空时的埋点 `productId=null` 处理；匹配度文案格式 | 键盘可达性（结果卡 Tab 顺序）、结果数 >50 时的分页/懒加载策略（本版不做，需在文档写明） |
| `category.js` | 搜索框、分类 chips、排序条（URL 联动）、结果统计、网格、空态（搜索无结果 / 分类无商品）、非法分类回退 | 空态文案与「清空搜索」按钮行为；加载骨架切换 | 桌面端左侧分类列表 + 面包屑 | 「周末特惠商品 n 件」入口（CR-01 后首页不再有特惠区，需产品确认是否保留）|
| `product-detail.js` | 图/价/规格 chip/数量步进器/服务承诺/详情/同类推荐/底部操作栏/售罄禁用、加购与立即购买（立即购买=加购+单选+跳购物车）、特惠倒计时 | 规格切换后价格实时刷新（已实现）→ 补「购物车中已有 n 件」提示；未登录加购守卫（已实现） | 桌面端 4 张缩略图占位；「立即购买」取消其他行勾选的反馈 | 倒计时归零 Toast「周末特惠已结束」+ 价格回退 |
| `cart.js` | 行渲染（勾选/图/标题/规格/价格/步进器/删除）、全选、合计与优惠、结算栏 + 桌面摘要卡、空态、删除确认 Modal、结算 Modal（收货信息 + 演示环境提示 + 下单） | 结算 Modal 的收货信息**默认预填**（`getReceiver()`）与失败内联；数量手输非法值回弹 + Toast；「+」到库存/99 上限提示 | 行级 loading；错误时保留上次有效合计并标记「数据可能不是最新」；编辑态删除按钮 | 桌面端列宽对齐（勾选 44/图 72/单价 100/数量 120/小计 100/操作 60）已在 CSS 就绪，需实测微调 |
| `orders.js` | 状态 Tab（URL 联动）、订单卡（订单号/状态标签/缩略图/金额/时间）、明细展开（同一时间只展开一张）、再次购买、空态、骨架 | 刚下单卡片高亮 2 秒；「再次购买」跳过下架商品计数提示（后端已返回 `skipped`） | 桌面端卡片横向布局 | 明细区「演示环境不接入支付与退款」文案位置 |
| `profile.js` | 账号头卡（头像/昵称/脱敏手机号/邮箱）、资料完善度卡、订单四宫格（角标）、我的周末卡（倒计时+已省）、功能列表、退出登录、关于 Modal（清空演示数据）、收货信息 Modal | 退出登录 Modal 二次确认（已实现）→ 补 Toast 与购物车内存态清理（`store.clearSession()` 已调用） | 资料完善度 n=4 时收起为一行绿字（已实现）；「去完善」跳 `#/onboarding?step=n`（已实现） | 桌面端左栏 sticky 账号卡（CSS 就绪，需实测）|
| `settings-security.js` | 三分组列表、昵称/密码/邮箱/密码提醒 4 个 Modal（含校验与内联错误）、注销三步 Modal（后果说明 + 勾选 + 确认词，未满足时按钮禁用）、退出登录 | 换绑邮箱的**验证码倒计时**（当前仅发送 + dev 提示）；注销成功后清理与跳转（已实现）；旧密码错误时清空该字段并聚焦 | Modal 提交 loading 与字段只读（`setLoading` 已实现，需接校验）；修改密码成功 Toast「密码已更新…」（已实现） | 登录手机号行「不可修改」标签（已实现）；行高 60px 桌面端微调 |
| `not-found.js` | 图标/标题/说明/两个按钮、`?doc=` 协议说明段落 | — | 展示用户请求的原始 hash（`.notfound__hash` 已就绪，需从 router 传入） | 次级按钮文案与图标 |
| `main.js` / `router.js` / `store.js` | 引导、13 条路由、守卫链、回跳、动态加载、全局错误兜底、跨标签页同步、局部重渲染 | — | 会话过期时 Toast「登录已过期，请重新登录」并把 redirect 带上（当前仅清会话） | 页面切换过渡动效（本版不做） |
| `tools/validate.mjs` | 87 项断言（含 CR-01 6+9 项） | — | 按 C 新增的业务逻辑补充断言（保持零依赖、全绿） | 输出耗时统计 |

---

## 附录 A · 文件清单与行数（本阶段交付，不含 docs）

> 统计命令：`Get-ChildItem -Recurse -File -Include *.js,*.mjs,*.css,*.html,*.md | ForEach-Object { (Get-Content $_).Count }`（**含空行**）。

| 文件 | 行数 | 文件 | 行数 |
|---|---|---|---|
| `index.html` | 71 | `src/js/pages/home.js`（CR-01 重写） | 233 |
| `server.mjs` | 184 | `src/js/pages/search.js`（CR-01 新增） | 273 |
| `README.md` | 64 | `src/js/pages/category.js` | 205 |
| `src/js/main.js` | 183 | `src/js/pages/product-detail.js` | 304 |
| `src/js/router.js` | 352 | `src/js/pages/cart.js` | 292 |
| `src/js/store.js` | 199 | `src/js/pages/orders.js` | 166 |
| `src/js/core/constants.js` | 712 | `src/js/pages/profile.js` | 198 |
| `src/js/core/validators.js` | 345 | `src/js/pages/settings-security.js` | 313 |
| `src/js/core/security.js` | 136 | `src/js/pages/login.js` | 257 |
| `src/js/core/domain.js` | 488 | `src/js/pages/register.js` | 150 |
| `src/js/core/money.js` | 92 | `src/js/pages/onboarding.js` | 302 |
| `src/js/core/dom.js`（新增） | 153 | `src/js/pages/forgot-password.js` | 204 |
| `src/js/core/search.js`（CR-01 新增） | 326 | `src/js/pages/not-found.js` | 31 |
| `src/js/core/ranking.js`（CR-01 新增） | 134 | `src/styles/tokens.css` | 106 |
| `src/js/api/storage.js` | 209 | `src/styles/base.css` | 191 |
| `src/js/api/mock-api.js` | 1504 | `src/styles/layout.css` | 384 |
| `src/js/components/header.js` | 212 | `src/styles/components.css` | 1023 |
| `src/js/components/tabbar.js` | 86 | `src/styles/pages.css` | 1162 |
| `src/js/components/toast.js` | 92 | `src/styles/responsive.css` | 392 |
| `src/js/components/modal.js` | 231 | `tools/validate.mjs` | 1095 |
| `src/js/components/field.js` | 370 | `docs/02-architecture.md`（本文件） | 643 |
| `src/js/components/product-card.js` | 114 | | |

**合计：42 个代码文件 + 本架构文档，13538 行**（不含 `docs/` 其他文档）。

---

## 附录 B · 术语与缩略语

| 术语 | 含义 |
|---|---|
| RUL-xx | 00 号文档 §六的主代理裁决记录，对后继子代理有约束力 |
| CR-01 | 变更单：主页改搜索引擎模式 + 搜索/成交双榜（`docs/05-change-requests.md`） |
| 整数分 | 所有金额以「分」为单位的整数存储与运算，仅渲染时格式化（RUL-05） |
| 首登引导 | 注册/首次登录后强制完善昵称与密码的 4 步流程（RUL-06 守卫） |
| dev 提示条 | 开发模式下展示明文验证码的提示条（`data-role="dev-code-tip"`） |
| 事件聚合榜单 | 榜单名次由 `searchEvents`/`dealEvents` 实时聚合，禁止硬编码（CR-01 R17） |
| 局部重渲染 | `store.select(selector, cb)` 只在被选中切片变化时重渲染对应区域 |

