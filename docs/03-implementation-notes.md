# 双休购物 · 实现说明与自测报告（S3 / C · Feature Engineer）

> 文档编号：03｜工作区：`C:\shuangxiugou`｜作者：S3 细节实现工程师
> 上游：`docs/00-master-workflow.md`（R1–R14、RUL-01..14）、`docs/05-change-requests.md`（CR-01）、
> `docs/01b-cr01-search-design.md`（★CR-01 最终口径）、`docs/01-product-design.md`、`docs/02-architecture.md`
> 自测命令：`node tools/validate.mjs`（116 项断言，退出码 0）、`node tools/e2e-render.mjs`（15 个场景全通过，退出码 0）、
> `.qa/probe.mjs`（C 自建的真实浏览器链路探针，50 项全通过，退出码 0）

---

## 交接摘要（给质检员）

1. **交付状态**：B 的结构化骨架已实现为可交付应用。三条自测通道全绿：Node 纯逻辑断言 116/116、无头渲染 15/15 场景、真实浏览器账号链路 50/50 项。
2. **本轮的三个真实缺陷（已修，建议回归复验）**：① `router.context()` 不注入 `store`，导致**所有页面**的登录态判断退化为「未登录」（登录后加购/购物车/下单全链路失效）；② `.empty-state{display:flex}` 覆盖了 UA 的 `[hidden]`，隐藏空态仍然渲染；③ `modal.confirm()` 的对话框点确认后不关闭（且 `modal.open` 对同步返回值的 `onConfirm` 不执行 close），main.js 顶栏「退出登录」因此完全无效。
3. **最不确定的 5 处**（请重点攻击）：
   - **(a) G 档「分词部分命中」的口径取舍**：01b §5.5 的字面公式下，单 token 查询（如「通勤」）r 恒为 1 → G 档恒为 75，会把描述档（30）与品牌/分类档（60）整体盖掉。我实现为「**tokens 数 ≥ 2 时才计算 G 档**」，01b §5.9 三个工作示例与 §11-7 三条断言在该口径下全部成立（已断言），但这是对 01b 字面公式的**收窄**，已登记在「对上游产物的调整点」。
   - **(b) 短查询阈值 0.5 的召回副作用**：RUL-10 把 ≤2 字查询的阈值降到 0.5 后，「耳机」会额外召回「有机小番茄 500g」（共用「机」字，相似度 0.5 → 50 分），「大米」会额外召回「云南蓝莓 大果」（共用「大」字）。这是「提高召回」的必然代价（01b §11-3 只要求「结果 ≥ 2 条且前两条为 p-1013/p-1014」，成立），但 QA 若断言 total === 2 会失败。
   - **(c) p-1016 跑步鞋的 categoryId**：01b §8.2 写 `cat-digital`，我改为 `cat-sport`，否则 RUL-11 要求的 6 个分类里会有一个**永久空分类**。
   - **(d) 种子成交事件条数 99**（01b §8.3 文字写「约 90 条」）：按 qty∈{1,2,3} 循环拆分的规则算出来就是 99，逐格件数与 §8.3 表格一致（可断言）。
   - **(e) 事件存量的滚动窗口语义**：单次访问后 localStorage 会持续累积用户事件（最多 2000/1000 条），日榜/周榜的榜首会随真实使用漂移。种子里「日榜第 1 = 保温杯(12 次)」只在**清空数据后的首次渲染**成立。
4. **需要重点验证的链路**：RUL-06 强制引导（**e2e 的 `onboarding-forced` 场景无法验证它**，见第 7 节）；验证码倒计时刷新后连续（基于 `sentAt`）；RUL-14 三条不重复计数条件；Modal 焦点陷阱与 Esc。
5. **自测已覆盖**：全部页面模块可解析、34 个静态资源 200、无横向溢出（360/390/414/768/1280）、账号链路 12 步真机流程、检索与榜单的确定性与分布断言、结算下单与成交事件落库。
6. **自测未覆盖（诚实标注）**：键盘 Tab 全链路顺序、色值对比度实测、屏幕阅读器播报、真实触屏手势、跨浏览器（仅 Chrome 152 无头）、`prefers-reduced-motion` 表现、并发多标签页同时操作、localStorage 配额耗尽。
7. **⚠️ 给主代理的重要提示**：`tools/e2e-render.mjs` 新增的 5 个 `*-auth` 场景（`onboarding-forced`/`profile-auth`/`cart-auth`/`orders-auth`/`security-auth`）用 `import('/src/js/api/mock-api.js')` 在**应用之外**建立会话，只写了 localStorage，**没有更新 store 内存态**；随后的同文档 hash 导航不会让应用重新引导，因此这些场景实际渲染的仍是「未登录 → 跳 #/login」，其「已登录（应用真实登录链路）」检查项只证明登录 API 返回 ok，**不能作为登录后页面可用的证据**。登录后页面由 `.qa/probe.mjs` 覆盖（50 项全绿）。若希望 e2e 覆盖登录态，需在 seed 步骤里追加 `const s = await import('/src/js/store.js'); s.store.setSession(r.data.session, r.data.user);`。

---

## 对上游产物的调整点

### 对 `docs/01b-cr01-search-design.md`（CR-01 最终口径）

| # | 01b 原文 | 实际实现 | 理由与影响面 |
|---|---|---|---|
| A1 | §9.4 `STORAGE_KEYS.searchEvents = 'sxg:events:search'`、`dealEvents = 'sxg:events:deal'` | **照 01b 执行**（B 原为 `sxg:search-events` / `sxg:deal-events`，已改名） | 01b 优先级最高；`SCHEMA_VERSION` 由 1 升到 2 触发一次性重建，旧键不再使用 |
| A2 | §5.5 `G = 40 + round(r × 35)`，仅要求 `r ≥ 1/3` | 追加条件 **`tokens.length ≥ 2`** 才计算 G 档 | 单 token 查询不存在「**部分**命中」；否则描述档 30 与品牌/分类档 60 永远被 G 档 75 覆盖，CR-01 分值表失去意义。01b §5.9 三个示例、§11-7 三条断言在此口径下全部成立（已断言）。影响：单字词/两字词的分数分布与字面档一致 |
| A3 | §5.8 合并规则 `start <= end + 1` | 照此实现（B 的旧实现为 `start <= end`） | 01b 为 binding；原 B 断言「间隔 1 字符 → 两个区间」已按 01b 修正为「间隔 ≥ 2 字符才是两个区间」，覆盖未削弱 |
| A4 | §5.5 `A = 100`：keywords/tags 元素**完全相等**记 100；RUL-09 同 | 照此实现（B 的旧 `scoreProduct` 把 `keywords` 完全相等记 80） | B 的旧断言与 RUL-09/01b §2 裁定 1 冲突，已改为「完全相等 100 / 包含 80」两条断言 |
| A5 | §8.2 新增 6 条商品（p-1013…p-1018），其中 p-1016 `categoryId: 'cat-digital'` | 商品数据逐字段照抄，**仅 p-1016 归类 `cat-sport`** | RUL-11 要求「分类 6 个」，而 01b 的 6 条新商品全在 `cat-digital`；照抄会留下永久空的 `cat-sport`。影响面：仅 1 个字段，检索分数与榜单断言不受影响（`cat-sport` 名「运动户外」也未参与命中） |
| A6 | §8.2 只给了 4 条既有商品的 brand/keywords 示例（「其余同理」） | 12 条全部补齐（`PRODUCT_SEARCH_PATCH` 补丁表），keywords 2–8 个、归一化后 2–10 字 | 召回字段缺失会导致「吐司/洗衣凝珠/垃圾袋」等词搜不到；补丁表避免改写 01 §6.7 已冻结的价格/销量/标签 |
| A7 | §8.3 成交事件「约 90 条」 | 实际 **99 条** | 按 01b 自己的拆分规则（qty ∈ {1,2,3} 循环）逐格计算的结果；每格件数与 §8.3 表格完全一致（已断言 day=18/周=26） |
| A8 | §9.6 「联想逻辑放 `pages/search.js` 或 `components/field.js`，二者只能其一」 | 放在 `components/field.js`（导出 `renderSearch` / `bindSearch` / `setSearchError` / `getSearchValue` / `bindCodeButton`） | 首页、结果页、分类页、顶栏四处**共用同一份实现**（全站唯一检索入口）；field.js 本身就是表单字段组件，语义相符 |
| A9 | §5.8 `highlightRanges(text, q) -> { ranges, text }` | 返回值是**区间数组**，并挂载非枚举的 `.ranges`（指向自身）与 `.text` | 同时满足 01b §9.2 口径与 B 既有断言（`highlightRanges(...).length`、`deepEqual(h, [])` 仍成立）；非枚举是为了不污染 `deepEqual` |
| A10 | §9.2 `rankBySearch(events, win, now, products, limit)`；B 为 `rankBySearch(events, products, win, limit, options)` | 两种调用**都支持**（第 2 参数是字符串 → 01b 口径；是数组 → B 口径） | 不破坏 02 号契约里已登记的签名，同时满足 01b 断言写法；`windowRange` 同时返回 `{start,end}` 与 `{from,to}` |
| A11 | §3.1 S6「首屏可点击元素 ≤ 20」 | 移动端顶栏不渲染搜索框（`.app-header__nav` 仅 ≥1024px 显示），首屏可点击元素 ≈ 18 | 与 01b §3.3 桌面端线框图一致 |
| A12 | §7.5 空榜兜底文案 | 照实现，文案「暂无{日榜/周榜}统计，先看看热销商品」，并用 `isFallback` / `metricUnit` 标记 | 种子数据保证正常情况下不触发，兜底用于极端场景 |

### 对 `docs/02-architecture.md`（模块契约）

| # | 02 原文 | 调整 | 理由与影响面 |
|---|---|---|---|
| B1 | `router.context()` 返回 `{ router, navigate, replace, back, refresh }` | **追加 `config.context` 合并**，main.js 注入 `{ store, toast, modal, api }` | 页面普遍使用 `ctx.store`（11 处）；不注入时登录态判断全部退化为「未登录」（P0 缺陷）。既有字段与语义不变，属**扩展**而非改签名 |
| B2 | `core/search.js` 导出 `normalizeQuery / scoreProduct(product,tokens,opts) / searchProducts(products,q,opts) / highlightRanges(text,tokens) / sortItems / buildDictionary / fieldsOf` | 全部**保留**，并新增 01b §9.2 要求的 `normalizeText / normalizeChars / levenshtein / diceCoefficient / similarity / windowSimilarity / simThreshold / searchCatalog / SEARCH_LIMITS`；`editDistance`、`fuzzyThresholdFor` 作为兼容别名保留 | 01b §9.2 是 binding；旧签名继续可用（validate 的既有断言全部照跑） |
| B3 | `core/ranking.js` 导出 `windowRange / eventsInWindow / aggregateSearchEvents / aggregateDealEvents / rankBySearch / rankByDeal / topKeywords / getRanking` | 全部**保留**，新增 `inWindow / aggregateSearch / aggregateDeal / dealHeatMap / hotKeywords / fallbackRankList` | 同上；`aggregateSearch/aggregateDeal` 按 01b §7.3 的 `{rows,total}` 返回，旧函数为薄封装 |
| B4 | `components/field.js` 契约仅列表单字段相关导出 | 新增 `renderSearch / bindSearch / setSearchError / getSearchValue / bindCodeButton` | CR-01 §六 要求「全站唯一检索入口」，验证码倒计时也要跨 4 个页面复用；属扩展，未改既有导出 |
| B5 | `api/mock-api.js` 方法清单 | 新增 `getSearchSuggest / getHotKeywords / getSearchEvents / getDealEvents / getSearchHistory / pushSearchHistory / clearSearchHistory(同步) / setPendingRedirect / getPendingRedirect / clearPendingRedirect / buildSeedEvents`；`searchProducts` 返回值扩展为 01b §9.5 的字段超集 | 01b §9.5 binding；旧字段（`items/fallback/tookMs/isEmpty`）保留，B 的既有 mock-api 断言全部照跑 |
| B6 | `constants.js` `SEARCH_LIMITS` | 取值对齐 01b §5.7：`HISTORY_MAX 8→10`、`HOT_MAX 8→6`、`QUERY_MAX 40→20`，并新增 `MAX_RESULTS/PAGE_SIZE/SUGGEST_MAX/RANK_LIMIT` | 01b binding；页面的输入框 `maxlength` 随之为 20（01b §6.1） |
| B7 | 目录契约 `pages/` 无新增文件 | **未新增任何文件**（全部在既有文件内扩展） | 保持 02 号目录契约零漂移 |
| B8 | `modal.confirm` 语义未定义 | 明确：`onConfirm` 返回 Promise 或同步值（返回 `false` 才保持打开），否则关闭对话框 | 修复「确认后不关闭」缺陷；既有调用（`async onConfirm`）语义不变 |
| B9 | 模块数量 | 34 个 JS 模块（原 32） | 未新增文件，仅在既有文件中追加导出 |

---

## 需求实现矩阵

> 结论口径：**通过** = 有自动化断言或真机浏览器证据；**部分** = 已实现但仅有代码审查/间接证据；**未实现** = 明确未做。

| ID | 需求 | 实现位置 | 自测结论 |
|---|---|---|---|
| R1 | 手机号注册（`1[3-9]\d{9}`，非法即时内联，已注册提示去登录） | `pages/register.js`（render/mount 全链路）、`api/mock-api.js` `register()`、`core/validators.js#validatePhone` | **通过**（validate：5 条；probe：注册链路未跑，但「已注册号码 → 内联 + 去登录」在 register 的 `PHONE_EXISTS` 分支与 mock 断言中覆盖） |
| R2 | 首次验证码登录：6 位码 / 60s 节流 / 5 分钟过期 / 5 次作废 / 开发模式提示 | `pages/login.js`（`bindCodeButton` + `restoreCodeState`）、`core/domain.js#reduceCode`、`api/mock-api.js#sendSmsCode/verifySmsCode/getSmsCodeState` | **通过**（validate：12 条；probe：真机取码 → 倒计时禁用态 → 提交登录 4 项） |
| R3 | 首登强制引导（昵称→密码→邮箱→密码提醒，可跳过项标注） | `router.js`（RUL-06 守卫）、`pages/onboarding.js`（四步 + 指示器 + 完成页）、`pages/login.js#finishLogin` | **通过**（probe：9 项，含强制跳转、跳过说明、完成页摘要 2/4、`profileCompleted` 落库） |
| R4 | 昵称 2–16、唯一性冲突提示 | `core/validators.js#validateNickname`、`pages/onboarding.js#submitNickname`、`components/field.js` | **通过**（validate：9 条；probe：唯一性冲突内联提示） |
| R5 | 密码 8–20 含大小写+数字、强度条、二次确认、改密需旧密码 | `core/security.js#scorePassword`、`pages/onboarding.js`、`pages/settings-security.js#openPassword` | **通过**（validate：14 条；probe：强度条 level=medium、旧密码错误内联） |
| R6 | 邮箱格式 / 换绑需验证码 / 脱敏展示 | `core/validators.js#validateEmail/maskEmail`、`pages/settings-security.js#openEmail` | **通过**（validate：8 条 + 换绑 1 条；probe：`x***@example.com`） |
| R7 | 密码提醒二选一（10–50 字提醒语 / 密保问题+答案） | `core/validators.js#validatePasswordReminder`、`pages/onboarding.js`、`pages/settings-security.js#openHint`、`pages/forgot-password.js` | **通过**（validate：13 条 + 2 条；probe：第 4 步二选一渲染） |
| R8 | 双通道登录 / 记住我 / 错误次数与锁定 | `pages/login.js#submitCode/submitPassword`、`core/domain.js#reduceUser` | **通过**（validate：9 条；probe：密码登录成功回跳 + 会话落 localStorage） |
| R9 | 忘记密码三步 + 成功后展示该账号密码提醒 | `pages/forgot-password.js`（三步 + 本地先校验再提交）、`api/mock-api.js#resetPassword` | **通过**（validate：1 条含未设置分支的 API 断言；页面交互为**部分**：未做真机逐步验证，见第 8 节） |
| R10 | 个人中心/账号安全六项操作 | `pages/settings-security.js`、`pages/profile.js` | **通过**（validate：改密/换绑提醒/注销共 5 条；probe：页面渲染、脱敏、改密 Modal 旧密码校验、注销 Modal 确认词校验、退出登录） |
| R11 | 双休购物业务（分类/详情/加购/购物车/订单） | `pages/category.js`、`pages/product-detail.js`、`pages/cart.js`、`pages/orders.js`、`core/money.js` | **通过**（validate：购物车整数分 447.00、结算、订单统计共 16 条；probe：加购→购物车 ¥39.90→结算→订单 3 条；e2e：5 个页面场景无溢出） |
| R11′ | 主页 = 搜索引擎模式（无 Banner/宫格/倒计时） | `pages/home.js`（品牌语 + 搜索框 + 双榜）、`styles/pages.css` | **通过**（e2e：home-mobile/home-desktop/narrow-360 场景 + outline 实测；禁止区块在 DOM 中不存在） |
| R12 | 双端兼容（360 不破版；≥1024 顶部导航 + 多列） | `styles/responsive.css`、`styles/layout.css` | **通过**（e2e 15 个场景 `overflowPx=0`；360/390/1280 三档实测；移动端底部 TabBar / 桌面端无 TabBar 已断言） |
| R13 | 可访问性（label / aria-live / focus-visible / ≥44px / 跳过导航） | `components/field.js`、`styles/base.css`、`index.html`（skip-link） | **部分**：label 关联、aria-live、44px（`--tap-min`）、skip-link、`:focus-visible` 均已实现且有静态断言；**Tab 顺序与对比度未自动化验证** |
| R14 | 可运行/可验证 | `server.mjs`、`tools/validate.mjs`、`README.md` | **通过**（validate 116 项退出码 0；34 个资源 Invoke-WebRequest 全 200；`/nonexistent-page` 回退 index.html 200） |
| R15 | 文本模糊检索（第一版核心功能） | `core/search.js`（归一化→分词→打分→排序）、`pages/search.js`、`api/mock-api.js#searchProducts` | **通过**（validate：21 条；probe：信息条/高亮/匹配度/命中字段/排序切换/URL 同步） |
| R16 | 双榜（日榜 + 周榜，各 Top10 + 前三徽标） | `core/ranking.js`、`pages/home.js`、`api/mock-api.js#getRanking` | **通过**（validate：8 条 01b §8.4 断言 + 兜底；probe：日/周榜首不同、榜单点击跳详情；e2e outline：双榜上下堆叠/左右双列） |
| R17 | 搜索与成交事件可统计 | `api/mock-api.js`（`recordSearchEventInternal` / `appendDealEvents` / 种子注入 / 过期重注入） | **通过**（validate：事件聚合、3 秒去重、分页与切换排序不重复计数、下单写成交事件共 6 条；probe：下单后 dealEvents 递增） |

---

## CR-01 验收点自测

| ID | 期望 | 结论 | 证据 |
|---|---|---|---|
| CR01-1 | 首页无 Banner/分类宫格，搜索框为视觉中心，页面「简单」 | **通过** | `.qa/outline-home-mobile.txt`：`#view` 内第一个 form 即 `.search-form`，其上只有 `.home-brand` 一行；无 `[data-role=banner|countdown|category-shortcut|weekend-deals|delivery-promise|recommend-grid]`；首屏仅「品牌语 + 搜索框 + 6 热门词 + 历史行 + 两个榜单」 |
| CR01-2 | 输入「耳机」→ ≥1 条耳机类商品，按匹配度降序 | **通过** | validate「CR01-2」：`items[0].id === 'p-1013'`、前两条 `['p-1013','p-1014']`、`score === 100`；probe：结果页 `first=p-1013 mark=1`、`匹配度 100%`、`命中：商品名 / 关键词` |
| CR01-3 | 错别字「耳击」仍能召回 | **通过** | validate「§11-8 / CR01-3」：`levenshtein('耳击','耳机')===1`、`windowSimilarity('耳击','无线蓝牙耳机 半入耳式')===0.5`、`items[0].score===50` |
| CR01-4 | 乱码「zzzzqqqq」→ 不得空白页 | **通过** | validate：`total===0` 且 `fallback.length>0`、`fallbackKind ∈ {related,hot}`；页面空态含主/副文案 + 热门词 chips + 「相近商品/本周热销」区块 + 「清空关键词重新搜索」 |
| CR01-5 | 日/周榜内容不同且非空，前三名有徽标 | **通过** | validate 01b §8.4：搜索榜 day=p-1015/12 次、week=p-1013/20 次；成交榜 day=p-1010/18 件、week=p-1004/26 件；probe：切换周榜后 `day=p-1015 ≠ week=p-1013`；e2e outline 首行可见 `1 🥤 316 不锈钢保温杯 500ml ¥89.00 搜索 12 次` |
| CR01-6 | 榜单条目点击 → 对应商品详情 | **通过** | probe：`榜单条目点击进入对应商品详情 hash=#/product/p-1015 expect=p-1015`；整行是 `<a href="#/product/{id}">`（键盘可达） |
| CR01-7 | 搜索若干次后榜单计数变化（非硬编码） | **通过** | validate「CR01-7」：写入 3 条事件后 metric +3；probe 中真实搜索使日榜 `无线蓝牙耳机 搜索 5 次 → 8 次` 可复现；页面无任何写死的名次数组 |
| CR01-8 | 360 / 1280 首页布局正确、无横向滚动 | **通过** | e2e：`narrow-360 overflow=0px`、`home-desktop 1280px overflow=0px searchBox centeredOffset=0 w=638`；360 下移动端底部 TabBar 存在、桌面端不存在 |
| CR01-9 | 未登录可浏览首页与搜索页，点加购才要求登录 | **通过** | e2e：search-desktop 未登录渲染成功；probe：未登录点加购 → `#/login?redirect=%2Fproduct%2Fp-1010` + Toast「请先登录」，登录后回到原页 |

---

## 浏览器渲染证据

### 1) `node tools/e2e-render.mjs --port 5199 --out .qa --cdp 9401`（真实输出，退出码 0）

```
▸ 浏览器：C:\Program Files\Google\Chrome\Application\chrome.exe
▸ Chrome/152.0.7977.83
✓ home-mobile           390px  overflow=0px  text=912  h1="双休购物 · 搜你想买的"  bottomNav=true
✓ home-desktop         1280px  overflow=0px  text=931  h1="双休购物 · 搜你想买的"  bottomNav=false
✓ search-desktop       1280px  overflow=0px  text=474  h1="耳机"  bottomNav=false
✓ login-mobile          390px  overflow=0px  text=153  h1="双休购物"  bottomNav=true
✓ register-mobile       390px  overflow=0px  text=196  h1="注册双休购物"  bottomNav=true
✓ onboarding-mobile     390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ cart-mobile           390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ profile-mobile        390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ security-desktop     1280px  overflow=0px  text=204  h1="双休购物"  bottomNav=false
✓ narrow-360            360px  overflow=0px  text=912  h1="双休购物 · 搜你想买的"  bottomNav=true
✓ onboarding-forced     390px  overflow=0px  text=912  h1="双休购物 · 搜你想买的"  bottomNav=true
✓ profile-auth          390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ cart-auth             390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ orders-auth           390px  overflow=0px  text=161  h1="双休购物"  bottomNav=true
✓ security-auth        1280px  overflow=0px  text=204  h1="双休购物"  bottomNav=false
✓ 全部 15 个场景通过
```

### 2) 我从 outline 文本中读出的布局事实（不是「应该没问题」）

| 事实 | 数值证据（`.qa/outline-*.txt`） |
|---|---|
| 移动端搜索框 = 视口宽 − 34px、高 50px、居中 | `searchBox {"x":17,"y":142,"w":356,"h":50,"centeredOffset":0}`（390px 视口） |
| 桌面端搜索框 640px 并居中 | `searchBox {"x":321,"y":134,"w":638,"h":50,"centeredOffset":0}`（1280px，左右外边距≈320px） |
| 两个榜单在移动端**上下堆叠** | `div.rank-grid [16,353 358x1070]` → `section.rank-block [16,353 …527]`、`section.rank-block [16,896 …527]`（第二块 y=896，第一块结束于 880） |
| 移动端底部固定导航只有 TabBar，顶栏只有一个 | `fixedBars: [{header,atTop:true,h:57},{nav,atBottom:true,h:56}]` |
| 桌面端无底部 TabBar | `home-desktop bottomNav=false`（e2e 断言）+ outline 中 `fixedBars` 无底部项 |
| 首页首屏顺序 = 品牌语 → 搜索框 → 热门词 → 历史词 | outline 缩进层级：`h1.home-brand [95,97]` → `form.search-form [16,141 358x52]` → `div.chip-row [16,209]` → `div.chip-row [16,281]` |
| 结果页桌面端为「左 200px 说明卡 + 右结果区」 | `aside.search-side [72,301 200x382]`、`div.search-results [296,301 912x1428]`；信息条 `找到 3 件商品 · 用时 3.3ms` |
| 结果页按钮式分页生效（18 条数据、3 条命中时直接显示全部） | `div.search-more [296,825 912x24] | 已显示全部 3 条结果` |
| 榜单条目含名次徽标、emoji 缩略图、价格与度量值 | `1 🥤 316 不锈钢保温杯 500ml ¥89.00 搜索 12 次`（与 01b §8.3 的近 24h 分布一致） |

### 3) `.qa/probe.mjs`（C 自建、真实浏览器 + CDP，50 项全通过，退出码 0）

覆盖并逐项断言：种子重建 → 首页榜单 → 未登录加购守卫 → 密码登录 + 回跳 → `store` 会话 → 详情页加购 → 购物车（¥39.90 / 结算 1 件）→ 订单 2 条示例 + 状态标签 → 个人中心脱敏 → 账号安全脱敏 + 改密 Modal 旧密码校验 + 注销 Modal 确认词校验 + 退出登录 → 未完善资料账号验证码登录（开发模式取码 + 倒计时禁用）→ 强制引导四步（昵称冲突 → 强度条 medium → 跳过邮箱 → 跳过提醒 → 完成页摘要 2/4）→ 结算下单（写成交事件、订单 +1、购物车清空）→ 结果页高亮/排序/URL → 榜单点击 → 日周榜差异 → 全程 0 控制台错误。

```
✓ 种子数据在清空后重新注入（18 商品 / 2 演示账号）  users=2
✓ 首页种子榜单日榜第 1 = 保温杯（搜索 12 次）
✓ 未登录加购被守卫拦截 → #/login  hash=#/login?redirect=%2Fproduct%2Fp-1010
✓ 密码登录成功并回跳到守卫记录页  hash=#/product/p-1010
✓ 购物车合计使用整数分格式化（¥39.90）
✓ 订单页含 2 条示例订单  cards=2
✓ 未完善资料账号登录后被强制引导到 #/onboarding  hash=#/onboarding?step=1
✓ 完成页显示资料完善度 2 / 4（跳过了邮箱与提醒）
✓ 提交订单写入成交事件（R17）
✓ 搜索榜日榜第 1 ≠ 周榜第 1（日=保温杯 p-1015 / 周=耳机 p-1013）
✓ 全部 50 项通过
```

### 4) 未能自动化验证的项目（如实标注）

- 键盘 Tab 全链路顺序、焦点环可见性（`outline` 只能给出坐标与尺寸，无法证明焦点可见）；
- 颜色对比度（`tokens.css` 注释里已背书 4.69:1/6.4:1，但未实测）；
- 屏幕阅读器播报效果、真实触屏手势、iOS Safari / Firefox 兼容性；
- `prefers-reduced-motion` 下的动画降级表现；
- 忘记密码页的三步真机交互（其 API 链路已断言）；
- 顶栏头像下拉菜单的键盘 (Esc/点击外部) 行为。

---

## 手动测试脚本（质检员照做即可复现）

> 统一前置：`node server.mjs`（默认 <http://127.0.0.1:5173>）；需要干净数据时先执行 `localStorage.clear()` 后刷新（应用会自动重新种子化 18 商品 / 6 分类 / 2 演示账号 / 181 条搜索事件 / 99 条成交事件）。

| # | 前置 | 操作 | 期望结果 |
|---|---|---|---|
| 1 | 首次打开（localStorage 为空） | 打开 `#/` | 极简首页：一行品牌语 + 居中搜索框 + 热门词/历史词 chips + 两个榜单；无 Banner/宫格/倒计时；榜单日榜第 1 = 保温杯「搜索 12 次」 |
| 2 | 首页 | 输入框留空点「搜索」 | 不跳转，输入框下方内联提示「请输入搜索关键词」；`sxg:events:search` 条数不变 |
| 3 | 首页 | 输入「。。。」点「搜索」 | 不跳转，提示「请输入有效的搜索关键词」 |
| 4 | 首页 | 输入「耳机」回车 | 跳 `#/search?q=耳机&sort=relevance&page=1`；信息条「找到 3 件商品 · 用时 Xms」；前两条为 无线蓝牙耳机(p-1013)、主动降噪头戴式耳机(p-1014)；标题中「耳机」被 `<mark class="hl">` 包裹；卡片显示「匹配度 100%」与「命中：商品名 / 关键词」 |
| 5 | 结果页 | 依次点「价格 ↑ / 价格 ↓ / 销量」 | 列表重排、URL `sort` 同步为 `replace`（后退键不会在排序间反复跳），命中数与匹配度不变 |
| 6 | 结果页 | 输入错别字「耳击」回车 | 仍能召回 p-1013 / p-1014（匹配度 50%），标题高亮「耳机」 |
| 7 | 结果页 | 输入「zzzzqqqq」回车 | 不空白：主文案「没有找到「zzzzqqqq」相关的商品」+ 副文案 + 热门词 chips + 「相近商品/本周热销」6 条 + 「清空关键词重新搜索」按钮 |
| 8 | 首页 | 搜索「耳机」「车厘子」「耳机」→ 回首页 | 历史 chips 显示「耳机」「车厘子」共 2 条（耳机置顶）；点「清空」→ Modal「确定清空搜索历史？」→ 确认后整行隐藏 + Toast「搜索历史已清空」 |
| 9 | 首页 | 记录搜索榜日榜第 1 的度量值 → 搜索窗口内从未出现的词（如「吐司」）→ 回首页 | 对应商品度量值 +1（证明榜单由事件聚合）；3 秒内重复搜索同一个词计数不变 |
| 10 | 首页 | 搜索榜切「周榜」，再单独把成交榜切「周榜」，然后把搜索榜切回「日榜」 | 每次只刷新目标榜单（另一个不闪骨架）；刷新页面后两个榜单都回到「日榜」 |
| 11 | 首页榜单 | 点日榜第 1 名条目 | 进入 `#/product/{该条目 data-product-id}`，详情页商品与条目一致；整行可用键盘 Tab 聚焦后回车打开 |
| 12 | 未登录 | 打开商品详情 → 点「加入购物车」 | Toast「请先登录」并跳 `#/login?redirect=%2Fproduct%2F...`；登录成功后回到该商品详情页 |
| 13 | 未登录 | 打开 `#/login`，验证码通道输入未注册号码 13712345678 → 点「获取验证码」 | 手机号字段内联报错「该手机号尚未注册，请先注册」并出现「立即注册」入口（携带该号码跳 `#/register?phone=13712345678`） |
| 14 | `#/login` 密码通道 | 用 13800138000 + 错误密码连续提交 5 次 | 每次内联提示剩余次数；第 5 次后出现「密码错误次数过多，请 15 分钟后再试，或改用验证码登录」+「改用验证码登录」按钮（点击切到验证码通道） |
| 15 | `#/login` 验证码通道 | 输入 13900139000 → 获取验证码（页面显示开发模式验证码）→ 提交 | 登录成功 → **强制**进入 `#/onboarding?step=1`，显示「首次登录需完善资料」与「第 1 / 4 步 · 昵称」 |
| 16 | 引导第 1 步 | 输入已被占用的昵称「周末买手小林」→ 下一步 | 内联提示「该昵称已被使用，换一个试试」；改成「囤货达人9001」后进入第 2 步 |
| 17 | 引导第 2 步 | 输入 `Abcd1234` + 二次确认 | 强度条显示「中」；两次不一致时内联「两次输入的密码不一致」；通过后进入第 3 步 |
| 18 | 引导第 3、4 步 | 分别点「跳过」 | 第 3 步标注「本步可以跳过」；第 4 步两种提醒方式二选一；完成后显示账号摘要（昵称/脱敏手机号/邮箱未绑定/密码提醒未设置/完善度 2 / 4）→「进入首页」 |
| 19 | 已登录 13800138000 | `#/cart` → 加购 p-1010 ×1 → 结算 | 结算 Modal 显示商品明细、商品总额、已优惠、运费「周末达免运费」、应付合计与「演示环境不接入支付」说明；提交后跳 `#/orders?status=paid`，订单 +1，购物车已结算行清空 |
| 20 | 已登录 | `#/settings/security` → 修改密码 → 输入错误当前密码 | Modal 不关闭，旧密码字段内联「当前密码不正确」；改对后 Toast「密码已更新，下次登录请使用新密码」 |
| 21 | 已登录 | 注销账号 → 输入「删除」→ 勾选确认 → 提交 | 内联「确认词不正确，请输入"注销"」；输入「注销」并勾选后账号注销、会话清除、跳回 `#/login`；再注册同号码可成功 |
| 22 | 已登录 | 顶栏头像 → 退出登录 → 确认 | 会话清除并跳 `#/login`；点浏览器后退不会回到受保护页（守卫再次拦截） |
| 23 | 任意页面 | 把视口设为 360 / 390 / 414 / 768 / 1024 / 1280 | 均无横向滚动条；<1024px 有底部 TabBar、≥1024px 为顶部导航 + 居中容器；≥1024px 首页双榜左右并排、结果页左侧出现说明卡 |
| 24 | 任意 Modal | 打开后按 Esc、再打开后 Tab 循环 | Esc 关闭；Tab 焦点在对话框内循环；关闭后焦点回到触发按钮 |
| 25 | 任意页面 | 按 Tab 从浏览器地址栏进入页面 | 第一个焦点是「跳到主要内容」链接，回车后焦点落到 `#view` |

---

## 已知限制与未实现项

1. **无真实后端**：所有数据在浏览器 `localStorage`（键前缀 `sxg:`），换浏览器/清缓存即回到种子状态；「数据库」= 18 条商品的内存快照。
2. **无支付**：下单即生成订单并跳 `#/orders`，页面对此有明确产品级说明（`PAYMENT_NOTICE` / `PAYMENT_TOAST`），不是空白占位。
3. **验证码为演示实现**：开发模式直接在页面显示 6 位验证码（`MOCK_DEV_MODE = true`），无真实短信通道；密码哈希为演示级 `sxh1$` 方案，不可用于生产。
4. **搜索为前端全量检索**：18 条商品下 P95 检索 < 5ms；商品量级上万时需要倒排索引与后端支持，当前算法的复杂度是 O(商品数 × 字段长度)。
5. **短查询召回噪声**：见「交接摘要」第 3 条 (b)，2 字查询在 0.5 阈值下会因共用单字产生 50 分噪声结果。
6. **事件只增不减**：搜索事件上限 2000 条、成交事件上限 1000 条，超出丢弃最旧；长时间使用后榜单会被真实行为主导（设计如此）。
7. **种子只在必要时重注入**：`now − eventsSeededAt > 12h` 且该 kind 近 24h 无事件时才重注入；期间若用户只搜过几次，日榜会反映这些真实事件。
8. **未实现（明确不做）**：收货地址簿（仅单条收货信息）、优惠券/满减引擎（促销仅作展示标签）、商品评价、退款/售后流程、站内消息、真实图片（全部用 emoji，无 CDN 依赖）、搜索历史单条删除（01b §4.4 明确本版本不做）。
9. **可访问性残余风险**：Tab 顺序、对比度、屏幕阅读器播报未做自动化验证，仅做了静态保证（label 关联、`aria-live`、44px 触控、`:focus-visible`、skip-link、Modal 焦点陷阱 + Esc）。
10. **浏览器覆盖**：仅在 Chrome 152 无头模式下验证；未在 iOS Safari / Android Chrome / Firefox 实测。

---

## 附：本轮改动/新增文件清单（非空行数）

| 文件 | 行数 | 说明 |
|---|---|---|
| `src/js/core/search.js` | 622 | **重写**：01b §5 归一化/分词/打分/高亮/联想（兼容 B 旧签名） |
| `src/js/core/ranking.js` | 284 | **重写**：01b §7 滚动窗口/聚合/全序名次/兜底（双签名） |
| `src/js/core/constants.js` | 756 | 追加 SEARCH_RULES / RANK_* / MESSAGES.search（01b §9.4）、事件键更名、SCHEMA_VERSION=2、路由标题修正 |
| `src/js/api/mock-api.js` | 1820 | 18 商品 + 6 分类、01b §8.3 事件种子与过期重注入、检索/联想/榜单/事件 API、待回跳地址 |
| `src/js/pages/home.js` | 317 | **重写**：搜索引擎式首页 + 双榜（日/周独立切换 + 键盘 ←/→） |
| `src/js/pages/search.js` | 450 | **重写**：结果页六态 + 高亮 + 匹配度 + 命中字段 + 按钮式分页 + 兜底 + 桌面说明卡 |
| `src/js/pages/login.js` | 501 | **实现**：双 Tab 登录、验证码链路、锁定出口、记住我、回跳 |
| `src/js/pages/register.js` | 297 | **实现**：注册链路、协议勾选禁用提交、已注册拦截 |
| `src/js/pages/onboarding.js` | 593 | **实现**：四步引导 + 指示器 + 完成页摘要 + pendingRedirect |
| `src/js/pages/forgot-password.js` | 388 | **实现**：三步找回 + 本地先校验 + 密码提醒展示（含未设置分支） |
| `src/js/pages/settings-security.js` | 455 | **实现**：改昵称/改密/换绑邮箱/改提醒/退出/注销（Modal 二次确认 + 确认词） |
| `src/js/pages/category.js` | 177 | 搜索框改跳 `#/search`，删除 `?q=` 结果态（01b A9） |
| `src/js/components/field.js` | 700 | 追加 `renderSearch/bindSearch/bindCodeButton`（全站唯一检索与倒计时实现） |
| `src/js/components/modal.js` | 213 | 修复：`onConfirm` 同步返回时关闭对话框 |
| `src/js/components/header.js` | 194 | 顶栏搜索改用共享实现 + `bindHeaderSearch` |
| `src/js/router.js` | 321 | `context()` 合并 `config.context`（注入 store/toast/modal/api） |
| `src/js/main.js` | 177 | 注入页面上下文、顶栏搜索跳 `#/search`、退出登录改用 `modal.confirm` 的 Promise 语义 |
| `src/styles/base.css` | 167 | 追加 `[hidden]{display:none!important}` 兜底 |
| `src/styles/pages.css` | 1334 | 追加 CR-01 组件（搜索框/chips/联想面板/榜单行/mark 等） |
| `src/styles/responsive.css` | 400 | 追加 CR-01 断点（640px 居中搜索框、双榜双列、结果页两栏） |
| `src/styles/tokens.css` | 100 | 追加 `--search-max: 640px` |
| `tools/validate.mjs` | 1386 | 87 → **116** 项断言（新增种子分布、检索口径、分页/事件、账号链路、模块健康检查） |
| `docs/03-implementation-notes.md` | 本文档 | — |

> `.qa/` 目录（截图、outline、e2e-report.json、probe.mjs、probe-report.json、validate-out.txt）已在 `.gitignore` 中，属自测证据，不属交付代码。
