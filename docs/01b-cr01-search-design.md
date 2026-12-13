# 双休购物 · CR-01 增量设计：搜索引擎式首页 + 搜索/成交双榜（01b）

> 文档编号：01b｜版本：v1.0｜作者：S1 产品设计师｜工作区：`C:\shuangxiugou`
> 上游：`docs/05-change-requests.md`（CR-01，已批准生效）、`docs/00-master-workflow.md` §三 R1–R14 / §五之二 / §六 裁决记录、`docs/01-product-design.md`（本文件对其 §3.5 等条款做修订）
> 下游：`docs/02-architecture.md`（B）、`docs/03-implementation-notes.md`（C）、`docs/04-qa-report.md`（D）
> **效力**：CR-01 覆盖 01 号文档 §3.5（首页 page-home）及一切冲突条款；本文件是 CR-01 的最终设计口径。账号链路（R1–R10）与 R12–R14 **不变**，继续以 01 号文档为准。
> 技术前提（不可变）：零依赖原生 HTML5 + CSS3 + ES Modules，无构建、无 CDN、无后端；**本项目所谓「数据库」= localStorage 中的商品数据集（`sxg:products`），检索 100% 在前端完成**；金额一律整数分；hash 路由；文案全中文。

---

## 1. 交接摘要（给下游）

1. **交付物与效力**：本文件是 CR-01 的增量设计。01 号文档 §3.5 首页规格**整节作废**，由本文件 §3 取代；01 号文档其余部分（含账号链路 R1–R10、R12–R14）继续有效，冲突一律以本文件为准。
2. **核心旅程**：`#/`（顶栏 + 一行品牌语 + 视觉中心搜索框 + 热门/历史 chips）→ 输入并回车 → `#/search?q=…&sort=relevance&page=1` → 结果列表（命中词 `<mark>` 高亮 + 匹配度百分比 + 命中字段标签）→ 点卡片进商品详情 → 加购（此时才要求登录）。
3. **决策 1｜全站唯一检索入口**：搜索只发生在首页搜索框、联想面板、结果页搜索框三处，全部走 `#/search`。分类页原有的 `getProducts({q})` 朴素 `includes` 过滤**停止作为搜索路径**，分类页搜索框改为跳 `#/search?q=`——同一个词必须只有一种排序结果。
4. **决策 2｜检索与排名是纯函数**：`core/search.js`（归一化/分词/打分/高亮）与 `core/ranking.js`（窗口/聚合/排名）不得触碰 `window`、`document`、`localStorage`；输入商品数组与事件数组，输出确定结果，`tools/validate.mjs` 必须能直接 import 断言。
5. **决策 3｜打分完全确定**：满分 100；`base` = 各命中档位的最高分；`bonus = max(0, min(5, 命中字段数 − 1))`；`score = min(100, base + bonus)`。同分次序 = 销量↓ → 近 7 天成交件数↓ → 价格↑ → `id` 字典序↑。算法内**禁止** `Math.random`、`Date.now()` 抖动、以及任何依赖遍历顺序的排序（`Array.prototype.sort` 必须给全序比较器）。
6. **决策 4｜榜单窗口定死为滚动窗口**：日榜 = `(now − 24h, now]`，周榜 = `(now − 168h, now]`。不使用自然日 / 自然周——理由是跨零点不清零、任何时刻打开都非空、且窗口是 `now` 的纯函数可被断言。
7. **决策 5｜榜单必须由事件派生**：`searchEvents` / `dealEvents` 落库后聚合出榜，页面与 mock 数据中**不得出现任何写死的榜单数组**。搜索事件由 `searchProducts()` 内部落库，成交事件由 `createOrder()` 逐行落库（见 §7.1）。
8. **决策 6｜短查询相似度阈值 0.5**：CR 给的 0.6 阈值对 1–2 字中文查询无法召回单字错别字（2 字串错 1 字，归一化编辑距离相似度恒为 0.50），因此 `len(nq) ≤ 2` 时阈值取 **0.5**、`len(nq) ≥ 3` 时取 **0.6**。这是**提高召回**而非降级，保证 CR01-3「耳击 → 耳机」成立。
9. **易错点 1｜错别字召回必须用等长滑窗比较**：拿整个字段串直接算相似度会漏召回——「耳击」对「无线蓝牙耳机 半入耳式」整串编辑距离相似度只有 0.33，而按等长窗口切成「耳机」后是 0.50，刚好过阈值。
10. **易错点 2｜高亮必须用 1:1 的 `normalizeChars` 索引映射**：`normalizeText` 会删除标点、折叠空白、改变长度，用它算出的下标去切原文必然错位；`normalizeChars` 逐字符 1:1 归一化（全角→半角、转小写、标点→空格），长度与原文严格相等。
11. **易错点 3｜搜索事件只在「用户真实发起一次新搜索」时落库**：条件为 `page === 1 && sort === 'relevance'`，且同一归一化关键词 3 秒内只记一次；分页、切换排序、刷新回放都不得重复计数，否则 CR01-7 的计数验证会失真。
12. **易错点 4｜种子事件必须相对 bootstrap 时刻生成并带 `seed: true`**：若不做「近 24 小时窗口真空则重新注入」的兜底，演示项目放置一周后日榜会变空，CR01-5 直接失败。
13. **数据扩容（必要，不是可选）**：商品从 12 条扩到 **18 条**并新增分类 `cat-digital`（数码家电 📱），因为 CR01-2 / CR01-3 要求「耳机」「耳击」能召回耳机类商品，而现有 12 条全是生鲜与日用，不扩数据这两条验收点必然失败（见 §8、§2）。
14. **分页方式**：结果页用**按钮式分页**（每页 12 条 +「加载更多」），不用无限滚动——数据集仅 18 条，无限滚动没有性能收益，却会破坏键盘焦点稳定性与 URL 可复现性（R13 要求可 Tab 走完全链路）。
15. **首页禁止清单**（出现任一即 CR01-1 不达标）：Banner / 轮播、秒杀或促销倒计时、分类宫格（≥3 个并排分类入口）、周末特惠商品专区、服务承诺条、任何自动播放动画、任何 ≥64px 高度的图片型媒体块。

---

## 2. 对上游产物的调整点

以下逐条列出与 `docs/01-product-design.md` 的冲突或缺口。**01 号文档不修改**，一律以本表登记，后继子代理按「修订后内容」执行。

| # | 01 号文档原文位置 | 原文要点 | 修订后内容 | 理由 |
|---|---|---|---|---|
| A1 | §2.1 页面树 | 页面树中无搜索页 | 在 `#/category` 与 `#/product/:id` 之间插入一行：`#/search   搜索结果 page-search   src/js/pages/search.js   [公开]`；query 参数 `q` / `sort` / `page` | CR-01 §六 要求新增结果页路由 |
| A2 | §2.2 路由守卫总表 | 12 行路由，无 search | 新增一行：页面 ID `page-search`｜hash `#/search`｜文件 `search.js`｜登录要求**公开**｜标题 `{q} · 搜索 · 双休购物`｜目的「按文本相似度检索商品并展示结果」；守卫优先级不变（不进入受保护路由集合，未完成资料的用户访问 `#/search` 仍被 RUL-06 拦回 `#/onboarding`） | 同上；并明确搜索不需要登录（CR01-9） |
| A3 | §3.5 首页 page-home | 欢迎区倒计时 + 搜索框 + 分类快捷入口 + 周末特惠专区 + 服务承诺条 + 推荐网格 | **整节作废**，由本文件 §3 取代：极简顶栏 + 一行品牌语 + 视觉中心搜索框 + 热门/历史 chips + 搜索榜 + 成交榜（各含日/周切换） | CR-01 §八 明确 §3.5 作废；CR-01 §三 禁止 Banner / 分类宫格 / 促销专区 |
| A4 | §1.4 双休日主题日历（首页欢迎区唯一文案来源） | 七套主题文案绑定在**首页欢迎区**并展示倒计时 | 表格与七套文案**保留**，但载体由「首页欢迎区」改为「分类页顶部与商品详情页周末特惠区」；首页不再出现主题倒计时，只保留一行固定品牌语「双休购物 · 搜你想买的」 | CR-01 §三 禁止首页出现倒计时；R11 的周末特惠要求仍由分类页 / 详情页承载 |
| A5 | §6.2 商品 Product 字段表 | `id/title/subtitle/categoryId/priceCents/originPriceCents/sales/tags/emoji/stock/specLabel/specs/dealId/desc/rating` | **新增 2 个字段**：`brand: string`（品牌，允许空串）、`keywords: string[]`（检索关键词，2–8 个，每个 2–10 字）；其余字段不变。召回字段映射见本文件 §5.3 | CR-01 §四.3 要求以 name/brand/category/tags/keywords/description 召回，现有模型缺 brand 与 keywords |
| A6 | §6.1 分类 Category | 固定 4 条分类 | **新增第 5 条**：`{ id:'cat-digital', name:'数码家电', emoji:'📱', desc:'耳机台灯小家电，周末换新正合适', order:5 }` | CR01-2 / CR01-3 要求「耳机」可被检索到；CR-01 §三 的热门词示例含「保温杯 / 运动鞋 / 台灯」 |
| A7 | §6.7 mock 数据清单 | 12 条商品、4 个分类 | **扩展为 18 条商品、5 个分类**，新增 `p-1013…p-1018`（见本文件 §8.2）；原 12 条的价格 / 销量 / 标签 / 分类**一律不变** | 同上；保持既有验收数据可复现 |
| A8 | §6.7 localStorage 键清单 | `sxg:users / session / cart / orders / code / lock / ui` | **新增 3 个键**：`sxg:search-history`（本机搜索历史，与账号无关）、`sxg:events:search`（搜索事件）、`sxg:events:deal`（成交事件）；`sxg:meta` 增加 `eventsSeededAt` 字段 | R17 要求行为可统计；搜索无需登录故历史必须是非用户级键 |
| A9 | §3.6 分类与商品列表页 | 分类页自带搜索框，回车跳 `#/category?q=…`，与分类/排序叠加 | 分类页**保留**分类浏览与 4 项排序，但其搜索框提交行为改为跳转 `#/search?q=…`；分类页不再渲染「搜索结果」态（原 `?q=` 分支废弃） | 全站只能有一套检索实现（本文件 §5），否则同一个词会出现两种排序结果 |
| A10 | §5 关键交互规则 | 无搜索相关规则 | 新增：搜索提交、联想、历史、无结果兜底、榜单切换（本文件 §4、§6、§7）；原 5.1–5.5 全部不变 | CR-01 §四 binding 契约 |
| A11 | §7 响应式与断点规格 | 7.1 断点总表按页面类型给出栅格 | **新增首页专属一行规则**：搜索框桌面端固定 640px 居中、移动端全宽（`100% − 32px`）；两个榜单卡片移动端上下堆叠、`≥1024px` 左右双列（各占 6/12 列）；其余断点规则不变 | CR-01 §三 明确双端布局差异 |
| A12 | §8 视觉设计规范 | 组件清单中无搜索框、chips、榜单行、`<mark>` | **不新增任何颜色/字号令牌**，仅新增 4 个组件规格（搜索框、chips 行、榜单行、高亮 `<mark>`），全部复用既有令牌，见本文件 §3.5、§6.4 | 视觉一致性；避免令牌膨胀 |
| A13 | §9 需求覆盖自检表 | R11 行为「首页周末特惠（周六/周日主题、限时倒计时）、分类…」 | R11 **修订为 R11′**：删除首页周末特惠与倒计时，其余保留；**新增 R15 / R16 / R17 三行**，逐条映射见本文件 §10 | CR-01 §二 新增需求编号 |
| A14 | §10 验收清单 | 25 条，含首页特惠与倒计时相关检查 | 原检查项 **22（双端布局）、23（触控与键盘）、25（刷新与深链接）继续有效**；原检查项中凡涉及首页特惠专区 / 分类快捷入口 / 欢迎区倒计时的断言**作废**；新增本文件 §11 的 18 条搜索与榜单检查项 | CR-01 §八 |
| A15 | §2.3 每页出入口 · 首页行 | 首页出口含「分类页（分类快捷入口）」 | 首页出口修订为：分类页（**仅经 TabBar「分类」或桌面顶部导航**）、搜索结果页（搜索框 / 热门词 / 历史词）、商品详情（榜单条目）、个人中心（顶栏头像）；**删除**「分类快捷入口」与「周末特惠专区」两个出口 | 与 A3 一致 |

**对 CR-01 内部表述的两处裁定（S1 确定口径，主代理可推翻）**

1. **CR-01 §四.4 分值表自相矛盾**：第 1 行「查询串与 name/keyword 完全相等 = 100」与第 3 行「keywords/tags 精确命中 = 80」对 keyword 精确命中给出两个分值。本文件裁定：**完全相等（===）= 100，包含关系（includes）= 80**，见 §5.5。
2. **CR-01 §四.4「归一化相似度 ≥ 0.6」对短查询不可达**：2 字中文查询错 1 字时归一化编辑距离相似度恒为 0.50，若死守 0.6 则 CR01-3 必失败。本文件裁定：`len(nq) ≤ 2` 时阈值 0.5，否则 0.6，评分区间仍为 CR 规定的 50–70，见 §5.4。

---

## 3. 首页规格（page-home 重写）

- **路由**：`#/`（公开，无需登录）｜**文件**：`src/js/pages/home.js`（重写）｜**标题**：`双休购物 · 搜你想买的`
- **目标**：让用户在 3 秒内明白「这里可以搜商品」，并在不滚动的情况下看到最热的搜索与成交走势。

### 3.1 「简单主页风格」可判定标准（七条硬指标，全部必须成立）

| # | 指标 | 判定方法（可执行） |
|---|---|---|
| S1 | **无营销区块** | DOM 中不存在 `[data-role="banner"]`、`.carousel`、`[data-role="countdown"]`、`[data-role="category-shortcut"]`、`[data-role="weekend-deals"]`、`[data-role="delivery-promise"]`、`[data-role="recommend-grid"]`（即 01 §3.5 的六个区块全部移除） |
| S2 | **搜索框是内容区第一个表单** | `#view` 内第一个 `<form>` 即搜索表单；其上方只有全局 `.app-header` 与一个 `<h1>` 品牌语 |
| S3 | **搜索框居中且独占一行（桌面端）** | `≥1024px`：搜索框宽度 `640px`（`--search-max`），`margin-left` 与 `margin-right` 差值 ≤ 2px；与品牌语间距 ≥ 24px、与下方 chips 间距 ≥ 16px |
| S4 | **搜索框尺寸达标（移动端）** | `<768px`：宽度 = 视口宽 − 32px（左右各 16px 页面边距）；高度 ≥ 48px；与顶栏间距 ≥ 24px |
| S5 | **首屏无媒体块** | 360×640 视口、未滚动时，高度 ≥ 64px 的图片型 / 媒体型块数量 = **0**（商品缩略图仅允许出现在首屏之下的榜单行内，尺寸 32×32px） |
| S6 | **首屏可点击元素 ≤ 20 个** | 统计首屏内 `a[href]`、`button`、`input`、`[role="tab"]` 的数量；构成 = 顶栏 1（头像 / 登录）+ 搜索框 1 + 搜索按钮 1 + 热门词 ≤ 6 + 历史词 ≤ 4 + TabBar 5 = ≤ 18 |
| S7 | **chips 至多两行** | 热门词一行（横向可滚动，单行不换行）、历史词一行（同上），且各自 `overflow-x: auto`、`flex-wrap: nowrap` |

### 3.2 布局骨架 · 移动端（<768px）

```
┌────────────────────────────────────┐
│  双休购物                  👤/登录  │  .app-header 56px（全局壳，同 01 §2.4）
├────────────────────────────────────┤
│                                    │  ← 上留白 ≥ 24px
│      双休购物 · 搜你想买的          │  <h1> 20px/600，居中，1 行
│                                    │  ← 下留白 ≥ 16px
│  ┌──────────────────────┐ ┌──────┐ │
│  │ 🔍 搜索商品，如：耳机 │ │ 搜索 │ │  搜索框高 48px，圆角 pill
│  └──────────────────────┘ └──────┘ │
│                                    │  ← 下留白 ≥ 16px
│  热门：耳机  车厘子  保温杯  抽纸 → │  chips 单行横向滚动
│  历史：台灯  跑步鞋        清空     │  chips 单行横向滚动（无历史则整行隐藏）
├────────────────────────────────────┤
│  最近高频搜索榜        [日榜][周榜] │  rank-block
│  ① 🎧 无线蓝牙耳机   ¥199.00        │  搜索 26 次
│  ② …（共 Top 10，前三名金银铜徽标） │  行高 44px
├────────────────────────────────────┤
│  最近高频成交榜        [日榜][周榜] │  rank-block
│  ① 🧻 原木抽纸 24 包  ¥39.90        │  成交 18 件
│  ② …（共 Top 10）                  │
└────────────────────────────────────┘
   TabBar 固定底部 56px + 安全区（全局壳）
```

- 两个榜单**上下堆叠**；每个榜单卡片白底、圆角 `--radius-md`、内边距 `--space-4`、阴影 `--shadow-1`、卡片间距 `--space-4`。
- 页面左右页面边距 16px（`--page-pad`），内容区宽度 = 视口宽 − 32px，**任何情况下不得横向滚动**。

### 3.3 布局骨架 · 桌面端（≥1024px）

```
┌──────────────────────────────────────────────────────────────┐
│ 双休购物   首页  分类  我的订单    [🔍 搜索商品        ]  👤 ▾ │ 顶部导航 64px（全局壳）
├──────────────────────────────────────────────────────────────┤
│                     （上留白 ≥ 64px）                         │
│                     双休购物 · 搜你想买的                     │
│                  ┌──────────────────────────┐ ┌──────┐        │
│                  │ 🔍 搜索商品，如：耳机     │ │ 搜索 │        │  640px 居中
│                  └──────────────────────────┘ └──────┘        │
│        热门：耳机  车厘子  保温杯  抽纸  台灯  跑步鞋          │
│        历史：运动鞋  蓝莓                              清空    │
├──────────────────────────────────────────────────────────────┤
│  ┌───────────────────────────┐  ┌───────────────────────────┐ │
│  │ 最近高频搜索榜  [日榜][周榜]│  │ 最近高频成交榜  [日榜][周榜]│ │
│  │ ① …  Top 10               │  │ ① …  Top 10               │ │
│  └───────────────────────────┘  └───────────────────────────┘ │
├──────────────────────────────────────────────────────────────┤
│  页脚（全局壳，仅桌面端）                                      │
└──────────────────────────────────────────────────────────────┘
```

- 容器最大宽 1200px（`≥1280px`）/ 1080px（1024–1279px），居中；两榜单左右双列各占 6/12 列，列间距 `--space-6`。
- 顶部导航中的搜索框与页面内搜索框**共用同一套联想与提交逻辑**（同一个 `mountSearch()` 函数，两个挂载点），提交行为完全一致：跳 `#/search?q=`。
- 平板 768–1023px：单列，两榜单上下堆叠，搜索框宽 `min(100% − 48px, 560px)` 居中。

### 3.4 元素清单（data-* 钩子）

| 元素 | 标签 / 类 | 钩子 | 说明 |
|---|---|---|---|
| 品牌语 | `<h1 class="home-brand">` | `data-role="home-brand"` | 固定文案「双休购物 · 搜你想买的」，不随日期变化 |
| 搜索表单 | `<form role="search">` | `data-role="home-search"` | `#view` 内第一个 form |
| 搜索输入 | `<input id="home-search-input">` | `data-field="searchKeyword"` | 属性见 §4.1 |
| 搜索按钮 | `<button type="submit">` | `data-action="search"` | 文案「搜索」，高 48px、宽 88px（移动端）/ 96px（桌面端） |
| 联想面板 | `<div role="listbox">` | `data-role="suggest-panel"` | 默认 `hidden`；结构见 §4.3 |
| 热门词区 | `<div class="chip-row">` | `data-role="hot-keywords"` | 前缀文案「热门：」，chip 为 `<button data-keyword="耳机">` |
| 历史词区 | `<div class="chip-row">` | `data-role="search-history"` | 前缀文案「历史：」，无历史时整行 `hidden`；含 `data-action="clear-history"` 文字按钮「清空」 |
| 搜索榜卡片 | `<section class="rank-block">` | `data-role="rank-search"` `data-kind="search"` | 标题「最近高频搜索榜」 |
| 成交榜卡片 | `<section class="rank-block">` | `data-role="rank-deal"` `data-kind="deal"` | 标题「最近高频成交榜」 |
| 窗口切换 | `<div role="tablist">` | `data-action="rank-window"` `data-window="day"｜"week"` | 两枚按钮「日榜」「周榜」，`aria-selected` 标记当前项；两个榜单各存一份窗口状态 |
| 榜单列表 | `<ol class="rank-list">` | `data-role="rank-list"` | 每项 `<li data-rank="1" data-product-id="p-1013">` |
| 榜单占位 | `<ol class="rank-list rank-list--skeleton">` | `data-role="rank-skeleton"` | 5 行骨架，加载时显示 |
| 榜单空态 | `<div>` | `data-role="rank-empty"` | 见 §7.5 兜底（兜底时此节点显示一行说明文案） |
| 榜单度量标签 | `<span>` | `data-role="rank-metric"` | 搜索榜「搜索 {n} 次」，成交榜「成交 {n} 件」 |

### 3.5 搜索框与榜单行视觉规格（复用 01 §8 令牌，不新增颜色）

| 组件 | 规格 |
|---|---|
| 搜索框容器 | 高 48px；背景 `--color-surface`；边框 1px `--color-border-strong`；圆角 `--radius-pill`；内左 16px 放 🔍 图标（`aria-hidden="true"`，20px）；聚焦时边框 2px `--color-brand-500` + `:focus-visible` 焦点环（2px `--color-brand-500` + 2px 偏移） |
| 搜索输入 | 字号 16px（**移动端禁止小于 16px，否则 iOS 聚焦自动放大**）；占位文字 `--color-ink-500`；`border: none; outline: none; background: transparent`；`font-variant-numeric: tabular-nums` |
| 搜索按钮 | 高 48px；主色实底 `--color-brand-600`（白字 4.69:1）；圆角 `--radius-pill`；文案「搜索」；hover `--color-brand-700` |
| chips | 高 32px；圆角 `--radius-pill`；背景 `--color-ink-100`；文字 13px `--color-ink-700`；水平内边距 12px；chip 间距 8px；**触控命中区用伪元素撑到 44px 高**（满足 R13） |
| 榜单行 | 高 44px；左侧名次徽标 24×24px（1/2/3 名分别为金 `#B45309` / 银 `#6A6A75` / 铜 `#A82C0C` 底 + 白字，其余为 `--color-ink-100` 底 + `--color-ink-500` 字）；emoji 缩略图 32×32px；商品名 14px 单行省略；价格 14px `--color-brand-600`；右侧度量值 12px `--color-ink-500` |
| 榜单行 hover / focus | 背景 `--color-brand-50`；整行 `<a href="#/product/{id}">` 保证键盘可达 |

### 3.6 六态

| 状态 | 触发 | 页面表现 |
|---|---|---|
| 默认 | 数据就绪 | 品牌语 + 搜索框 + 热门词（≤6）+ 历史词（≤10，可滚动）+ 双榜（各 Top 10，默认**日榜**） |
| 加载 | 首次进入、榜单数据未就绪 | 品牌语与搜索框**立即渲染**（纯本地，不依赖接口）；两个榜单卡片显示 5 行骨架（`--color-ink-100` + 1.2s shimmer），标题与窗口切换按钮保持可点 |
| 空 | 窗口内无事件且热销兜底也为空（理论不会发生） | 榜单卡片显示「暂无统计数据」+「去分类页逛逛」按钮；**不得出现空白卡片** |
| 错误 | 榜单接口失败 | 仅该榜单卡片替换为「加载失败」+「重试」按钮，另一个榜单与搜索区不受影响（区块级降级） |
| 成功 | 提交搜索 / 加购成功 | 提交搜索：跳结果页（不弹 Toast）；加购成功：Toast「已加入购物车」+ 操作按钮「去购物车」，TabBar 角标 +1 |
| 禁用 | 输入为空 | **搜索按钮不禁用**（与 01 §3.1 的按钮策略一致）：点击后聚焦输入框并显示内联提示「请输入搜索关键词」；唯一禁用场景是榜单切换按钮在加载中 `aria-disabled="true"`（视觉不禁用，防连点） |

### 3.7 主要交互与跳转

1. 点热门词 / 历史词 chip → 立即以该词发起搜索，跳 `#/search?q={encodeURIComponent(词)}&sort=relevance&page=1`。
2. 输入框回车或点「搜索」→ 走 §4.2 的提交前置校验 → 跳结果页。
3. 点榜单条目 → `#/product/{productId}`（整行 `<a href>`，无 JS 也能跳转）。
4. 切换日榜 / 周榜 → 仅重渲染该榜单（该卡片骨架 200ms 内完成），另一榜单状态不变；窗口选择**不写入 URL、不持久化**，刷新后回到日榜。
5. 未登录点「加购」→ 走 01 §5.5 的守卫（跳 `#/login?redirect=…`）；首页本身与搜索全程不需要登录。
6. 首页不提供「返回」箭头（是 TabBar 根页面），桌面端顶部导航的搜索框与页面内搜索框互不干扰但共用逻辑。

---

## 4. 搜索交互全过程

### 4.1 输入框行为

| 行为 | 确定规则 |
|---|---|
| 元素属性 | `type="search"`、`inputmode="search"`、`enterkeyhint="search"`、`autocomplete="off"`、`autocapitalize="off"`、`spellcheck="false"`、`maxlength="20"`（= `LIMITS.SEARCH_MAX`）、`aria-label="搜索商品"`、`role="combobox"` `aria-expanded` `aria-controls="search-suggest"` `aria-autocomplete="list"` |
| 占位文案 | 首页与结果页统一为「搜索商品，如：耳机」（输入框内），**不使用轮播占位词**（禁止自动播放动画） |
| 字号 | 16px（移动端不得小于 16px，否则 iOS 聚焦时自动放大页面） |
| 聚焦 | 显示 `:focus-visible` 焦点环（2px `--color-brand-500` + 2px 偏移）；若输入非空 → 展开联想面板；若输入为空且存在历史 → 展开面板并展示历史；输入为空且无历史 → 展开面板展示热门词 |
| 联想触发 | 输入长度 ≥ 1 个字符即触发，**不做防抖**（本地检索 < 5ms）；输入长度 = 0 时面板切回「历史 / 热门」视图 |
| 清空按钮 | 输入非空时，输入框右侧显示 ✕ 按钮（视觉 20px，触控命中区 44×44px，`aria-label="清空搜索词"`）；点击后清空输入、**保持焦点**、面板切回「历史 / 热门」视图，不关闭面板 |
| 回车 / 点「搜索」 | 若联想面板存在键盘高亮项 → 用该项文本作为关键词；否则用输入框原文。随后走 §4.2 校验 |
| 键盘导航 | `↑` / `↓` 在联想项之间移动（更新 `aria-activedescendant`），`Enter` 选中当前高亮项并立即提交，`Esc` 关闭面板但**保留输入内容**与焦点，`Tab` 移出输入框时面板关闭 |
| 失焦 | 点击面板以外区域关闭面板（用 `pointerdown` 捕获，避免 click 顺序问题）；焦点回到输入框时按上述聚焦规则重新展开 |
| 移动端差异 | 无 hover 样式；面板改为**覆盖在内容之上**的浮层（`position: absolute; z-index: var(--z-header)`），最大高度 `min(60vh, 320px)` 且内部可滚动，避免被软键盘顶出视口 |
| 桌面端差异 | 首页搜索框固定 640px 居中；顶部导航搜索框宽 `min(360px, 32vw)`；两处共用同一 `mountSearch(inputEl, panelEl)` 逻辑 |

### 4.2 提交前置校验

| # | 条件 | 处理 |
|---|---|---|
| 1 | `trim()` 后为空 | **不跳转**；聚焦输入框并显示内联提示「请输入搜索关键词」（`aria-live="polite"`，2 秒后自动消失）；不落任何事件 |
| 2 | `trim()` 后长度 > 20 | 输入框已由 `maxlength` 限制，提交前再截断为前 20 个字符（不报错） |
| 3 | 归一化后为空（如输入「。。。」「！！！」等纯标点） | 同第 1 条处理，提示文案改为「请输入有效的搜索关键词」 |
| 4 | 与**当前页面最后一次成功搜索**的词在 3 秒内完全相同（归一化后比较） | 仍跳转结果页，但**不重复落搜索事件**（防连点污染统计） |
| 5 | 通过校验 | 写入搜索历史（§4.4）→ `location.hash = '#/search?q=' + encodeURIComponent(词) + '&sort=relevance&page=1'`（用 `push`，保留后退能力） |

### 4.3 联想建议（suggest）算法

**输入**：输入框当前文本 `raw`；**输出**：最多 6 条建议 `{ word, count, type }`。

```
1. nq = normalizeText(raw)；若 nq 为空 → 输出空数组
2. 候选来源（每个词条先归一化，长度 ≥ 2 才参与）：
     ① 商品 keywords[]   → type = 'keyword'
     ② 商品 tags[]        → type = 'tag'
     ③ 分类 name          → type = 'category'
     ④ 商品 title 按空格切分后的片段（长度 2–8）→ type = 'title'
3. 匹配判定：候选词 w 命中当且仅当 w.startsWith(nq) 或 w.includes(nq)
     优先级：startsWith 命中 > includes 命中
4. count(w) = 该词条在 18 条商品中出现的次数（keywords/tags 按数组元素计，title 片段按出现商品数计，分类按该分类商品数计）
5. 排序（全序，保证确定性）：
     startsWith 降序（true 在前） → count 降序 → 词长升序 → 字典序升序
6. 去重：按归一化词去重，保留首次出现的 `word` 原文（用于展示与提交）
7. 截断：取前 6 条（SEARCH_SUGGEST_MAX）
```

**面板结构**：`<ul role="listbox" id="search-suggest">`，每项 `<li role="option" id="suggest-{i}" aria-selected="false">`，左侧为词（命中的前缀部分用 `<strong>` 加粗），右侧为 12px 次级色「{count} 件商品」。面板顶部若处于「历史 / 热门」视图，则显示分组标题「最近搜索」/「热门搜索」（同一时间只显示一组）。

### 4.4 搜索历史存储策略

| 项目 | 确定规则 |
|---|---|
| 存储键 | `sxg:search-history`（`STORAGE_KEYS.searchHistory`），**非用户级**——搜索无需登录，历史按「本机浏览器」维度共享 |
| 结构 | `[{ k: '原文关键词', n: '归一化关键词', at: 时间戳 }, …]`，数组按 `at` 降序 |
| 容量上限 | **10 条**（`SEARCH_HISTORY_MAX`）；写入第 11 条时丢弃最旧的一条 |
| 去重规则 | 按 `n`（归一化词）去重；重复搜索时把该条移到数组首位并把 `at` 更新为当前时间，`k` 更新为**用户最近一次输入的原文** |
| 写入时机 | 仅在 §4.2 校验通过并成功跳转结果页时写入一次（同一次搜索只写一条） |
| 读取与展示 | 首页与结果页输入框聚焦时展示最多 10 条 chip（单行横向滚动）；**不区分登录态**，退出登录 / 注销账号均**不清空** |
| 一键清空 | 「历史：」行右侧「清空」文字按钮 → Modal 确认「确定清空搜索历史？」（取消 / 清空）→ 清空并 Toast「搜索历史已清空」 |
| 单条删除 | 本版本不做（避免历史 chip 上的次级删除按钮破坏 44px 触控规范）；清空为唯一删除入口 |
| 数据损坏容错 | 读取时 `JSON.parse` 失败或结果不是数组 → 视为空数组并覆写为空数组（不抛错、不白屏） |
| 演示数据清理 | `clearDemoData()` 一并清空该键 |

### 4.5 加载态

| 阶段 | 表现 |
|---|---|
| 首页榜单加载 | 搜索区（品牌语 + 搜索框 + chips）**立即渲染**；两个榜单卡片各自显示 5 行骨架（`data-role="rank-skeleton"`），`aria-hidden="true"`，`prefers-reduced-motion` 下改为静态灰块 |
| 联想面板计算 | 同步完成（< 5ms），**不显示 loading**，避免面板闪烁 |
| 结果页检索 | 结果区显示 6 张卡片骨架（2 列 × 3 行）；信息条文案「正在搜索…」；排序条保持可点但点击无效（`aria-disabled="true"`）直到本次检索完成 |
| 加载更多 | 按钮文案变「加载中…」并 `aria-busy="true"`，4 行追加骨架；完成后按钮恢复或替换为「已显示全部 N 条结果」 |
| 榜单切换 | 仅该榜单内部替换为 3 行骨架，另一榜单不动 |

### 4.6 结果页六态

| 状态 | 触发 | 页面表现 |
|---|---|---|
| 默认 | 有命中（`total > 0`） | 搜索栏（预填 q）+ 信息条「找到 {total} 件商品 · 用时 {elapsed}ms」+ 排序条 + 结果列表（每页 12 条）+「加载更多」 |
| 加载 | 提交检索、切换排序、加载更多 | 见 §4.5 |
| 空（无结果） | `total === 0`（含放宽检索也为 0） | **绝不空白**：① 主文案「没有找到「{q}」相关的商品」；② 副文案「换个说法试试，或看看大家都在搜」；③ 热门搜索词 chips（Top 6）；④「相近商品」区块 —— 放宽检索 Top 6（§6.6），若放宽检索同样为空则该区块标题改为「本周热销」并展示按销量降序 Top 6；⑤「清空关键词重新搜索」按钮（清空输入并聚焦，不跳转） |
| 错误 | 接口返回 `ok:false`（`NETWORK_ERROR` 等） | 结果区替换为「搜索失败，请重试」+「重试」按钮（重试沿用同一 `q`/`sort`/`page`）；搜索栏保持可用 |
| 成功 | 检索完成 | 信息条显示命中数与耗时；列表按当前排序渲染；浏览器标题更新为 `{q} · 搜索 · 双休购物` |
| 禁用 | 无 `q`（直接访问 `#/search`） | 展示搜索栏 + 热门词 chips + 提示「输入关键词开始搜索」，**不发起检索、不显示空态文案**（这不是「搜不到」而是「还没搜」）；「加载更多」在加载中禁用 |

---

## 5. 匹配算法确定口径（★下游按此实现）

**总原则**：算法内部**禁止**出现 `Math.random`、`Date.now()` 参与打分、以及依赖对象键遍历顺序的比较。所有排序必须给出全序比较器，最后一律以 `id` 字典序升序兜底。**同样的商品数据 + 同样的事件数据 + 同样的输入词，必然得到完全相同的排序。**

### 5.1 归一化 normalizeText（用于检索与比较）

```
normalizeText(input):
  1. s = String(input ?? '')
  2. 全角转半角：逐字符，若码点在 0xFF01–0xFF5E 则减 0xFEE0；若为 0x3000（全角空格）则替换为半角空格
  3. s = s.toLowerCase()（对 ASCII 与 CJK 均为 1:1）
  4. s = s.replace(/[^0-9a-z\u4e00-\u9fff]+/g, ' ')   // 非「数字/小写拉丁/CJK」一律折叠为半角空格
  5. s = s.replace(/\s+/g, ' ').trim()
  返回 s
```

- 第 4 步一次性覆盖「去除标点、去除 Emoji、折叠空白」三件事，避免维护超长标点字符集造成实现分歧。
- 归一化后**只可能包含**：半角空格、`0-9`、`a-z`、CJK（`\u4e00-\u9fff`）。
- 示例：`' 无线 耳机！ '` → `'无线 耳机'`；`'iPhone 13' ` → `'iphone 13'`；`'IPHONE13'` → `'iphone13'`。

### 5.2 归一化 normalizeChars（用于高亮索引，1:1 保长）

```
normalizeChars(input):
  1. s = String(input ?? '')
  2. 逐字符处理，对每个字符 c：
       a. 全角转半角（同 §5.1 第 2 步）
       b. lower = c.toLowerCase()；c = (lower.length === 1 ? lower : c)   // 防止个别字符小写后变长
       c. 若 c 不满足 /[0-9a-z\u4e00-\u9fff]/，则替换为单个半角空格
  3. 返回与输入**长度严格相等**的字符串
```

- 因为长度 1:1，`normalizeChars(text)` 上的下标**就是**原文下标，高亮无需映射表。`normalizeChars` 不折叠空白、不删除字符。
- 页面渲染顺序：先用 `highlightRanges(原文, q)` 拿到区间，再按区间把原文切成 `[前段, <mark>命中</mark>, 后段, …]` 用 `document.createTextNode` 拼装（**禁止**用 `innerHTML` 拼接用户输入，防 XSS）。

### 5.3 召回字段与权重（字段映射表）

CR-01 §四.3 的字段名与本项目实际字段的映射（**下游按「实际字段」实现**）：

| CR 字段名 | 本项目实际字段 | 归一化取值变量 | 参与字面档 | 参与相似度兜底 | 权重说明 |
|---|---|---|---|---|---|
| name | `product.title` | `F.name` | A / B | ✅ | 最高权重（100 / 90） |
| keywords | `product.keywords[]`（**新增字段**） | `F.keywords` = 元素归一化后以空格连接 | A / C | ✅ | 高权重（100 / 80） |
| tags | `product.tags[]` | `F.tags` = 同上 | A / C | ✅ | 高权重（100 / 80） |
| brand | `product.brand`（**新增字段**） | `F.brand` | E | ✅ | 中权重（60） |
| category | 由 `product.categoryId` 查 `SEED_CATEGORIES` 得到的 `name` | `F.category` | E | ❌ | 中权重（60），不做相似度（分类词太短，噪声大） |
| description | `product.subtitle + ' ' + product.desc.join(' ')` | `F.description` | H | ❌ | 低权重（30），长文本不做相似度 |
| — | `F.all` = 上述 6 个字段用空格连接 | 用于分词覆盖率 G | — | — | — |

**明确排除**：`specs[].label`、`specLabel`、`emoji`、`dealId`、`rating`、`sales`、`stock`、`priceCents` 一律不参与召回（避免「2 斤装」「周末特惠」这类词污染结果）。

### 5.4 分词与相似度

**分词 tokenize(nq)**

```
1. segments = nq.split(' ')（nq 为 normalizeText 结果）
2. 对每个 segment：
   a. 纯 CJK（/^[\u4e00-\u9fff]+$/）：
        |segment| === 1 → [segment]
        |segment| === 2 → [segment]
        |segment| >= 3 → [segment] + 全部相邻 2-gram（i = 0…|segment|−2）
   b. 纯拉丁数字（/^[0-9a-z]+$/）：
        [segment] + 按「字母 ↔ 数字」边界切分出的子串（长度 ≥ 1）
        例："iphone13" → ["iphone13", "iphone", "13"]；"20000mah" → ["20000mah", "20000", "mah"]
   c. 混合 segment：先按字符类别（CJK / 拉丁数字）切段，再对每段套用 a 或 b
3. 词典词补充：对 buildDictionary() 返回的每个词典词 w（|w| ≥ 2），若 nq.includes(w) 则把 w 加入
4. 丢弃空串；按归一化值去重
5. 输出顺序固定为：长度降序 → 同长度字典序升序（保证 deterministic）
```

**词典 buildDictionary(products)**

```
词条来源（每个词条先 normalizeText，长度 2–10 才收录）：
  ① 所有商品 keywords[]  ② 所有商品 tags[]  ③ 所有非空 brand  ④ 5 个分类 name
  ⑤ 商品 title 按空格切分后的片段（长度 2–8）
去重后按 长度降序 → 同长度字典序升序 排列
```

**相似度函数（全部为纯函数、可单独断言）**

```
levenshtein(a, b)：标准动态规划，插入 / 删除 / 替换代价均为 1，返回非负整数
levSim(a, b) = (|a| === 0 && |b| === 0) ? 0 : 1 − levenshtein(a, b) / max(|a|, |b|)
bigrams(s)   = |s| === 1 ? [s] : { s[i]s[i+1] | i = 0…|s|−2 }   // 有序多重集
dice(a, b)   = 2 × |bigrams(a) ∩ bigrams(b)| / (|bigrams(a)| + |bigrams(b)|)
               // 多重集交集按 min(计数a, 计数b) 求和；分母为 0 时结果为 0
similarity(a, b) = a === b ? 1 : max(levSim(a, b), dice(a, b))

windowSimilarity(q, field):
  若 |field| < |q| → similarity(q, field)
  否则 → max over i ∈ [0, |field| − |q|] of similarity(q, field.slice(i, i + |q|))
  // 优化（必须实现）：若窗口与 q 无任何公共字符，直接记 0，跳过 DP

simThreshold(nq) = |nq| <= 2 ? 0.5 : 0.6      // 见 §2 裁定 2
```

**相似度兜底只在这两种字段上计算**：`F.name`、`F.keywords`、`F.tags`、`F.brand`（4 个）。
**懒计算规则（必须实现）**：只有当该商品在 A/B/C/E/H/G 六档中**全部未命中或最高分 < 50** 时，才计算 `simBest`；已字面命中的商品一律跳过相似度计算，保证 P95 检索耗时 < 30ms。

### 5.5 打分公式与各档分值

```
输入：nq（归一化查询串）、tokens（§5.4）、product、categoryName

档位（每条给出确定分值；适用则参与取最大值）：
  A = 100   | F.name === nq
            | keywords[] 或 tags[] 中存在元素归一化后 === nq
  B =  90   | |nq| >= 2 且 F.name.includes(nq)
  C =  80   | |nq| >= 2 且（keywords[] 或 tags[] 中存在元素归一化后 includes(nq)）
  E =  60   | |nq| >= 2 且（F.brand.includes(nq) 或 F.brand === nq）
            | 或 F.category === nq 或 F.category.includes(nq) 或 nq.includes(F.category)
  H =  30   | |nq| >= 2 且 F.description.includes(nq)
  G =  40 + Math.round(r × 35)，仅当 r >= 1/3
            r = matchedTokenCount / tokens.length
            matchedTokenCount = tokens 中满足 F.all.includes(token) 的去重 token 个数
  S =  50 + Math.round((simBest − T) / (1 − T) × 20)，仅当 simBest >= T
            T = simThreshold(nq)；simBest = max windowSimilarity(nq, f)，f ∈ {name, keywords, tags, brand}

base = max(所有适用档位的分值)        // 不适用者不参与
matchedFields = 字面命中字段集合 ∪ { S 档取到 simBest 的字段（并列时按字段优先级取第一个） }
字段优先级 = name > keywords > tags > brand > category > description
bonus = max(0, min(5, |matchedFields| − 1))
score = min(100, base + bonus)        // 满分 100，永不溢出
召回门槛：score > 0 才进入结果列表
```

**各档与 CR-01 分值表的对应关系（可逐条核对）**

| CR-01 表述 | 本文件档位 | 分值 | 说明 |
|---|---|---|---|
| 查询串与 name/keyword **完全相等** | A | 100 | 见 §2 裁定 1：完全相等给 100 |
| `name` 包含完整查询串 | B | 90 | 长度 ≥ 2 才判定，避免单字误召回 |
| `keywords`/`tags` **精确命中** | C | 80 | 裁定 1：这里的「精确命中」实现为「元素包含查询串」 |
| 分词后部分命中（按命中词数比例） | G | 40–75 | `r = 1` → 75；`r = 0.5` → 58；`r = 1/3` → 52 |
| `brand` 或 `category` 命中 | E | 60 | 包含与相等同分 |
| `description` 命中 | H | 30 | — |
| 编辑距离 / 相似度兜底（相似度 ≥ 0.6） | S | 50–70 | 阈值见 §2 裁定 2；`sim = T` → 50，`sim = 1` → 70 |
| （本文件新增）字段覆盖加权 | bonus | 0–5 | `min(5, 命中字段数 − 1)`，总分封顶 100 |

### 5.6 排序与并列次序

结果页默认排序 `relevance` 的比较器（**全序，必须逐级比较到 id**）：

```
compare(a, b):
  1. b.score − a.score                           // 匹配分降序
  2. b.product.sales − a.product.sales           // 销量降序
  3. b.dealHeat7d − a.dealHeat7d                 // 近 7 天成交件数降序（dealEvents 聚合，无数据记 0）
  4. a.product.priceCents − b.product.priceCents // 价格升序
  5. a.product.id < b.product.id ? −1 : (a.product.id > b.product.id ? 1 : 0)  // id 字典序升序
```

其余三种排序（`price-asc` / `price-desc` / `sales`）在**同一份命中集合**上重排，比较器同样以 `id` 字典序兜底；切换排序**不重新计分**，也不改变命中集合。

### 5.7 Top-N 截断

| 场景 | 上限 | 超出处理 |
|---|---|---|
| 单次检索返回的评分结果 | `SEARCH_MAX_RESULTS = 100` | 按 §5.6 排序后截断前 100 条；`total` 仍返回真实命中数，并置 `truncated: true`（页面在信息条追加「仅展示前 100 条」） |
| 结果页每页条数 | `SEARCH_PAGE_SIZE = 12` | 由 `page` 切片，追加式「加载更多」 |
| 联想建议 | `SEARCH_SUGGEST_MAX = 6` | 排序后取前 6 |
| 搜索历史 | `SEARCH_HISTORY_MAX = 10` | 超出丢弃最旧 |
| 榜单 | `RANK_LIMIT = 10` | 聚合排序后取前 10 |

### 5.8 高亮区间计算

```
highlightRanges(text, q):
  1. chars = normalizeChars(text)     // 与 text 等长
  2. nq = normalizeText(q)；若 nq 为空 → 返回 { ranges: [], text }
  3. 主路径：在 chars 中用 indexOf 循环查找 nq 的所有**非重叠**出现（命中后从 i + |nq| 继续），
     得到区间 [i, i + |nq|)
  4. 若主路径为空：对 tokens 中长度 ≥ 2 的词逐个做同样的非重叠查找，累计最多 8 个区间
  5. 若仍为空（该商品是纯相似度召回）：取 windowSimilarity 的最佳窗口，区间 = [bestIndex, bestIndex + |nq|)
  6. 合并：按 start 升序排序；若后一区间 start <= 前一区间 end + 1 则合并为一个
  7. 截断：若合并后所有区间覆盖的字符总数 > |text| × 0.5，则只保留第一个区间
  8. 返回 { ranges: [[start, end], …], text }
```

**渲染要求**：只对结果卡片的**商品标题**调用高亮；命中词包 `<mark class="hl">`，样式 `background: var(--color-brand-100); color: var(--color-brand-700); border-radius: 2px; padding: 0 2px;`，**不得改变字号、行高与字重**（避免列表抖动）；`<mark>` 不加 `aria-label`（屏幕阅读器按普通文本读）。若 `ranges` 为空，则不显示任何高亮，改为显示「匹配度 {score}%」与命中字段标签。

### 5.9 工作示例（用 §8.2 的真实种子数据演算，可直接作为断言用例）

**示例 1：q = "耳机"**（nq = `耳机`，|nq| = 2，T = 0.5，tokens = `["耳机"]`）

| 商品 | A 完全相等 | B name 包含 | C keywords/tags 包含 | G 分词 | S 相似度 | base | 命中字段 | bonus | score |
|---|---|---|---|---|---|---|---|---|---|
| p-1013 无线蓝牙耳机 半入耳式 | ✅ keywords 含「耳机」→ 100 | ✅ → 90 | — | — | 跳过（已字面命中） | 100 | name, keywords = 2 | 1 | **100** |
| p-1014 主动降噪头戴式耳机 | ✅ → 100 | ✅ → 90 | — | — | 跳过 | 100 | name, keywords = 2 | 1 | **100** |

排序：两者同分 → 销量 p-1013（3260）> p-1014（1420）→ 结果顺序 `[p-1013, p-1014]`。**CR01-2 通过**。

**示例 2：q = "耳击"（错别字）**（nq = `耳击`，|nq| = 2，T = 0.5，tokens = `["耳击"]`）

| 商品 | 字面档 | G 分词（r = 0/1） | S 相似度 | base | 命中字段 | score |
|---|---|---|---|---|---|---|
| p-1013 | 全部不命中 | 不适用（r = 0 < 1/3） | name 最佳窗口 `耳机`：levSim = 1 − 1/2 = 0.5，dice = 0 → simBest = 0.5 ≥ T → S = 50 + round(0) = **50** | 50 | name = 1 | **50** |
| p-1014 | 全部不命中 | 不适用 | 同 p-1013 → 50 | 50 | name = 1 | **50** |

排序：同分 → 销量 → `[p-1013, p-1014]`。**CR01-3 通过**。

**示例 3：q = "无线耳机"**（nq = `无线耳机`，|nq| = 4，T = 0.6，tokens = `["无线耳机", "无线", "线耳", "耳机"]`）

| 商品 | 判定 | base | score |
|---|---|---|---|
| p-1013（keywords 含「无线耳机」） | A 完全相等 → 100 | 100 | **100** |
| 假设商品仅有 keyword「蓝牙耳机」且 name 为「无线蓝牙耳机 X」 | A 否 / B 否（被「蓝牙」隔断）/ C 否；G：命中「无线」「耳机」→ r = 2/4 = 0.5 → 40 + round(17.5) = 58；S：simBest = 0.5 < 0.6 不适用 | 58 | **58** |

**示例 4：q = "zzzzqqqq"（乱码）**（nq = `zzzzqqqq`，|nq| = 8，T = 0.6）

所有商品：A/B/C/E/H 不命中；G 的 r = 0；S 的 simBest ≈ 0（8 个拉丁字符与中文字段无公共字符）→ `total = 0` → 放宽检索（§6.6）同样为 0 → 页面走「热门词 + 本周热销」兜底。**CR01-4 通过**。

---

## 6. 结果页规格（page-search）

- **路由**：`#/search?q=无线耳机&sort=relevance&page=1`（公开，无需登录）｜**文件**：`src/js/pages/search.js`（新增）｜**标题**：`{q} · 搜索 · 双休购物`

### 6.1 路由与 query 参数

| 参数 | 取值 | 默认 | 非法值处理 |
|---|---|---|---|
| `q` | 归一化前长度 1–20 的任意文本（URL 编码） | 无 | 缺失或 trim 后为空 → 渲染「输入关键词开始搜索」引导态（§4.6 禁用态），**不发起检索、不显示空结果文案** |
| `sort` | `relevance` / `price-asc` / `price-desc` / `sales` | `relevance` | 非枚举值 → 回退 `relevance`，用 `replace` 修正 URL，不弹错误 |
| `page` | 整数 ≥ 1 | `1` | 非数字 / < 1 → 回退 1；超过最大页 → 回退第 1 页并 Toast「已回到第一页」（info） |

**参数一致性规则**：搜索框内提交新词 → `push` 到 `#/search?q={新词}&sort=relevance&page=1`（排序与页码重置）；切换排序 → `replace` 为 `page=1` 并保留 `q`（不新增历史记录）；点「加载更多」→ `replace` 递增 `page`（避免后退键在页码间反复跳）。

### 6.2 布局骨架 · 移动端（<768px）

```
┌────────────────────────────────────┐
│  ←        搜索结果                  │ 全局 header（非 TabBar 根页面，显示返回箭头）
├────────────────────────────────────┤
│ ┌────────────────────────┐ ┌─────┐ │ 搜索栏（sticky top，高 56px）
│ │ 🔍 无线耳机            │ │搜索 │ │ 预填 q，可改写后重新提交
│ └────────────────────────┘ └─────┘ │
├────────────────────────────────────┤
│ 找到 2 件商品 · 用时 3ms            │ 信息条（data-role="result-meta"）
│ 综合  价格 ↑  价格 ↓  销量          │ 排序条（横向可滚动）
├────────────────────────────────────┤
│ ┌──────┐ 无线蓝牙<mark>耳机</mark>  │ 结果行卡：图 72×72 + 标题（高亮）
│ │  🎧  │ 蓝牙 5.3，单次续航 8 小时 │ 副标题 12px 次级色
│ └──────┘ ¥199.00  ~~¥299.00~~ 6.7折│ 价格行
│          已售 3260 · 匹配度 100%    │ 匹配度标签
│          [主动降噪] 命中：商品名    │ 标签行 + 命中字段
│                          [加入购物车]│ 加购按钮（44px）
├────────────────────────────────────┤
│        加载更多（还剩 0 条）        │ 按钮式分页
└────────────────────────────────────┘
```

### 6.3 布局骨架 · 桌面端（≥1024px）

两栏：左栏 200px 为「筛选说明卡」（静态：本次检索词、命中数、耗时、排序说明、热门搜索词 chips）；右栏为结果区，结果行卡改为**横向密集布局**（图 88×88 + 标题行与价格行同一行 + 右侧固定宽 140px 的加购按钮），每屏可容纳约 6 行。容器最大宽 1200px 居中，桌面端不使用「加载更多」而是**一页展示 12 条 + 底部同样的按钮**（保持两端口径一致，不做两套分页）。

### 6.4 结果卡片字段与高亮

| 字段 | 规格 |
|---|---|
| 缩略图 | Emoji 40px 居中于 72×72（桌面 88×88）浅渐变块，`aria-hidden="true"` |
| 标题 | 15px/600，最多 2 行；命中的查询词包 `<mark class="hl">`（§5.8 样式） |
| 副标题 | 12px `--color-ink-500`，1 行省略 |
| 现价 | 18px/700 `--color-brand-600`，`tabular-nums` |
| 原价 | 12px 删除线 `--color-ink-500` |
| 折扣标签 | 「6.7 折」，危险色描边红字胶囊（复用 01 §8.4 的折扣标签） |
| 销量 | 12px「已售 3260」 |
| **匹配度** | 12px `--color-ink-500`「匹配度 {score}%」；`score ≥ 90` 时用 `--color-success`（可量化，便于 QA 目测排序是否正确） |
| **命中字段标签** | 12px，形如「命中：商品名 / 关键词」；字段中文名映射：name→商品名、keywords→关键词、tags→标签、brand→品牌、category→分类、description→描述 |
| 加购按钮 | 44×44px（移动端图标按钮 / 桌面端「加入购物车」文字按钮）；未登录点击走守卫 `#/login?redirect=%2Fsearch%3Fq%3D…` |
| 整卡点击 | 跳 `#/product/{id}`（`<a href>` 包裹标题与缩略图，保证新标签页可打开） |

### 6.5 命中数与耗时展示

- 信息条文案固定为：**「找到 {total} 件商品 · 用时 {elapsedMs}ms」**；`total = 0` 时该条替换为空态标题。
- `elapsedMs` = `core/search.js` 内部从「开始归一化」到「排序完成」的耗时，取整毫秒：`performance.now()` 存在时用它，否则用 `Date.now()`。
- `truncated === true` 时追加「（仅展示前 100 条）」。

### 6.6 无结果兜底：放宽检索（relaxed）

当主检索 `total === 0` 时，**必须**自动执行一次放宽检索，用于填充「相近商品」区块：

```
放宽检索（仅用于兜底展示，不写入搜索事件的 resultCount）：
  仅计算相似度档 S'：T' = 0.35，simBest' = max windowSimilarity(nq, f)，f ∈ {name, keywords, tags, brand}
  额外接纳 2-gram Dice 系数 >= 0.20 的字段命中
  score' = 30 + round(sim' × 40)     // 区间 30–70
  排序沿用 §5.6（同分次序不变），取前 6 条
  全部为空 → 该区块标题改为「本周热销」，内容为全部商品按 sales 降序 Top 6（复用 product-card.js）
```

页面文案：区块标题「相近商品」（兜底为「本周热销」），副文案「没有完全匹配的词，你可能想找」。该区块**不显示匹配度**，避免误导。

### 6.7 分页方式：按钮式分页（确定选择）

- 每页 12 条，点「加载更多」追加下一页并 `replace` 更新 `page`；按钮文案「加载更多（还剩 {n} 条）」，`n = total − 已渲染条数`；全部加载完后按钮替换为一行居中文字「已显示全部 {total} 条结果」。
- **不采用无限滚动**，理由三条（写给下游，避免被"优化"掉）：① 数据集仅 18 条，每次检索 < 5ms，无限滚动没有任何性能收益；② 无限滚动会在用户滚动时插入 DOM，破坏键盘 Tab 焦点的稳定性，直接违反 R13「可键盘 Tab 走完全链路」；③ 分页状态可写入 URL（`page`），刷新与分享可复现，便于 QA 断言，而无限滚动的状态无法用 URL 复现。

### 6.8 状态清单

六态定义见 §4.6（默认 / 加载 / 空 / 错误 / 成功 / 禁用），本节补充渲染细节：

| 状态 | 渲染细节 |
|---|---|
| 加载 | 6 张行卡骨架（图块 72×72 + 3 行文字条）；`document.title` 暂为「搜索中… · 双休购物」 |
| 空 | 空态块 `data-role="empty-state"`：Emoji 🔍 48px + 主文案 + 副文案 + 热门词 chips（最多 6）+「清空关键词重新搜索」次要按钮；下方渲染「相近商品 / 本周热销」区块（复用 product-card.js，不显示匹配度） |
| 错误 | `data-role="result-error"`：Emoji ⚠️ +「搜索失败，请重试」+「重试」主按钮（沿用当前 q/sort/page） |
| 成功 | `document.title` = `{q} · 搜索 · 双休购物`；信息条与列表就绪；`aria-live="polite"` 播报「找到 {total} 件商品」 |
| 禁用 | 无 q 时：搜索栏 + 热门词 chips + 提示「输入关键词开始搜索」，不渲染排序条与「加载更多」 |

---

## 7. 榜单与统计模型

### 7.1 事件模型字段表

**搜索事件 searchEvents**（存储键 `sxg:events:search`，数组，容量上限 2000 条，超出丢弃最旧）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | 是 | `se-{at}-{seq}`，`seq` 为同毫秒序号 |
| keyword | string | 是 | 用户原始输入（trim 后 ≤ 20 字符） |
| normalizedKeyword | string | 是 | `normalizeText(keyword)` |
| productId | string \| null | 是 | 本次结果列表**第 1 名**的商品 id；无结果时为 `null` |
| resultCount | number | 是 | 本次检索的命中总数（截断前） |
| topProductIds | string[] | 是（扩展） | 结果前 5 名商品 id，用于并列次级度量；无结果时为空数组 |
| sort | string | 是（扩展） | 固定 `'relevance'`（只有默认排序落事件） |
| at | number | 是 | 事件时间戳（毫秒） |
| seed | boolean | 否 | `true` 表示种子事件（可被重注入清除）；用户事件无此字段 |

**成交事件 dealEvents**（存储键 `sxg:events:deal`，容量上限 1000 条）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | 是 | `de-{at}-{seq}` |
| productId | string | 是 | 商品 id |
| qty | number | 是 | 成交件数，整数 1–99 |
| unitPriceCents | number | 是 | 成交单价（分），**必须等于该商品下单时的 `priceCents` 快照** |
| orderId | string | 是（扩展） | 来源订单 id，便于对账与断言 |
| at | number | 是 | 事件时间戳 |
| seed | boolean | 否 | 同搜索事件 |

**写入时机（两条，缺一不可）**

1. `searchProducts(q, opts)` 内部：当且仅当 `opts.page === 1 && opts.sort === 'relevance'` 且「同一 `normalizedKeyword` 距上次记录 > 3000ms」时，落 1 条搜索事件。分页、切换排序、刷新页面回放、`getProducts` 调用**都不落**事件。
2. `createOrder(params)` 成功后：对订单的**每一行**落 1 条成交事件（`qty` 与 `unitPriceCents` 取自订单行快照，`at` 取订单创建时间戳）。

### 7.2 窗口口径（定死：滚动窗口，不用自然日 / 自然周）

```
windowRange('day',  now) = { start: now − 24  × 3600 × 1000, end: now }
windowRange('week', now) = { start: now − 168 × 3600 × 1000, end: now }
inWindow(at, range) = at > range.start && at <= range.end      // 左开右闭
```

**选择滚动窗口的三条理由**（写给下游与质检，防止被改成自然日）：① 任何时刻打开榜单都非空，不会出现「周一零点日榜全空」；② 窗口是 `now` 的纯函数，`tools/validate.mjs` 可传入固定 `now` 精确断言；③ 与 CR-01「**最近**高频」的语义一致（自然日统计的是「今天」，不是「最近 24 小时」）。时区与夏令时一律不影响计算结果。

### 7.3 聚合与并列处理规则

```
aggregateSearch(events, range):
  取 inWindow(at, range) 的事件 → 按 productId 分组（productId === null 的事件只计入「搜索总次数」，不进榜）
  每组：metric   = 组内事件条数（该商品作为第 1 名被搜到的次数）
        top5Hits = 组内事件中 topProductIds 包含该商品的次数
        lastAt   = 组内最大 at

aggregateDeal(events, range):
  取 inWindow(at, range) 的事件 → 按 productId 分组
  每组：metric      = Σ qty（成交件数）
        amountCents = Σ (qty × unitPriceCents)
        lastAt      = 组内最大 at
```

**并列处理（全序比较器，必须逐级比到 id）**

| 榜单 | 第 1 级 | 第 2 级 | 第 3 级 | 第 4 级 | 第 5 级（最终兜底） |
|---|---|---|---|---|---|
| 搜索榜 | `metric` 降序 | `top5Hits` 降序 | 商品 `sales` 降序 | `priceCents` 升序 | `productId` 字典序升序 |
| 成交榜 | `metric` 降序 | `amountCents` 降序 | 商品 `sales` 降序 | `priceCents` 升序 | `productId` 字典序升序 |

**名次规则**：并列**不做同名次**（不出现两个「第 2 名」），一律按上述全序排出 1、2、3…；因此名次与排序一一对应，`rank = index + 1`，徽标与名次必然一致。

### 7.4 Top-N 与榜单条目

- `RANK_LIMIT = 10`：日榜与周榜各自取前 **10** 名（不足 10 名时按实际数量渲染，不补空行）。
- 榜单条目字段（`getRanking` 返回的每一项）：
  ```
  { rank, productId, metric, metricUnit, product: { id, title, emoji, priceCents, tags }, isFallback }
  ```
- 展示：名次徽标（1/2/3 金银铜，其余灰底）→ 32×32 Emoji → 商品名（单行省略）→ 价格 `¥199.00` → 度量值：搜索榜「搜索 {metric} 次」、成交榜「成交 {metric} 件」。
- 整行 `<a href="#/product/{productId}">`，键盘可达；当前商品下架/删除时该条自动跳过（`product` 查不到则不渲染该行，名次顺延）。

### 7.5 榜单为空兜底

判定：该 kind 在该窗口下 `aggregate` 结果为空数组。

兜底：改用**全量销量榜**——全部商品按 `sales` 降序取前 10，返回 `isFallback: true`，度量值文案改为「累计销量 {sales}」，并在榜单列表上方显示一行说明：**「暂无{日榜/周榜}统计，先看看热销商品」**（12px `--color-ink-500`）。

这条兜底同时保证：CR01-5「两个榜单内容不同且均非空」在任何时刻都成立；用户看到的永远不是空白卡片。

### 7.6 榜单渲染与切换

1. 两个榜单卡片**各自独立**维护窗口状态（搜索榜与成交榜都默认「日榜」），互不影响。
2. 窗口切换按钮为 `role="tab"` + `aria-selected`，`aria-controls` 指向对应列表；`←` / `→` 键可在两个窗口按钮间切换并立即生效（键盘可达）。
3. 切换时只重渲染该卡片：列表替换为 3 行骨架，数据到达后替换为真实列表；另一卡片不动，搜索框焦点不丢失。
4. 窗口选择**不写入 URL、不持久化**——刷新后回到「日榜」（避免 `sxg:ui` 状态膨胀；日榜是 CR-01 图示的默认视图）。
5. 榜单条目的商品名与价格来自**商品快照**（读取时联表），价格随商品数据变化；度量值只能来自事件聚合。

---

## 8. 种子数据规格

### 8.1 分类扩容（1 条新增）

在 `SEED_CATEGORIES` 末尾追加（`order` 必须为 5，排在 4 条既有分类之后）：

```json
{ "id": "cat-digital", "name": "数码家电", "emoji": "📱", "desc": "耳机台灯小家电，周末换新正合适", "order": 5 }
```

**必须**同步检查：分类页 chips / 列表按 `order` 渲染后共 5 项；01 号文档 §6.1 的 4 条分类 id、名称、emoji、desc、order **一个字符都不改**。

### 8.2 商品扩容（6 条新增，p-1013 … p-1018）

新增商品的字段结构必须与既有 12 条完全一致（含 `priceCents` 为整数分、`specs` 首项 `priceDeltaCents === 0`、`rating` 为整数、`desc` 为 3 段）；**新增两个字段** `brand` 与 `keywords`（既有 12 条也需补齐这两个字段，否则召回字段缺失）。新增商品一律 `dealId: null`（不加入周末特惠，避免与生鲜日/囤货日主题冲突）。

```json
[
  {
    "id": "p-1013", "title": "无线蓝牙耳机 半入耳式", "subtitle": "蓝牙 5.3，单次续航 8 小时",
    "categoryId": "cat-digital", "brand": "声阔",
    "keywords": ["耳机", "无线耳机", "蓝牙耳机", "半入耳", "入耳式耳机", "运动耳机"],
    "priceCents": 19900, "originPriceCents": 29900, "sales": 3260,
    "tags": ["主动降噪", "热销"], "emoji": "🎧", "stock": 200,
    "specLabel": "规格", "specs": [
      { "id": "s-std", "label": "标准版", "priceDeltaCents": 0 },
      { "id": "s-pro", "label": "降噪版", "priceDeltaCents": 8000 }
    ],
    "dealId": null, "rating": 97,
    "desc": [
      "半入耳人体工学设计，单只 4.2g，久戴不胀耳。",
      "蓝牙 5.3 双设备连接，游戏模式延迟低至 60ms。",
      "单次续航 8 小时，配合充电仓可用 32 小时。"
    ]
  },
  {
    "id": "p-1014", "title": "主动降噪头戴式耳机", "subtitle": "40dB 深度降噪，续航 40 小时",
    "categoryId": "cat-digital", "brand": "声阔",
    "keywords": ["耳机", "头戴式耳机", "降噪耳机", "蓝牙耳机", "无线耳机", "耳罩"],
    "priceCents": 49900, "originPriceCents": 69900, "sales": 1420,
    "tags": ["主动降噪", "长续航"], "emoji": "🎧", "stock": 90,
    "specLabel": "规格", "specs": [
      { "id": "s-black", "label": "曜石黑", "priceDeltaCents": 0 },
      { "id": "s-white", "label": "月光白", "priceDeltaCents": 0 }
    ],
    "dealId": null, "rating": 96,
    "desc": [
      "双馈降噪深度 40dB，通勤地铁环境噪声抑制明显。",
      "40mm 动圈单元，支持 LDAC 高清编码。",
      "开启降噪续航 40 小时，充电 10 分钟可用 5 小时。"
    ]
  },
  {
    "id": "p-1015", "title": "316 不锈钢保温杯 500ml", "subtitle": "12 小时长效保温，一键弹盖",
    "categoryId": "cat-digital", "brand": "希诺",
    "keywords": ["保温杯", "水杯", "杯子", "不锈钢杯", "随行杯"],
    "priceCents": 8900, "originPriceCents": 12900, "sales": 2740,
    "tags": ["316 不锈钢", "保温 12 小时"], "emoji": "🥤", "stock": 320,
    "specLabel": "规格", "specs": [
      { "id": "s-500", "label": "500ml", "priceDeltaCents": 0 },
      { "id": "s-750", "label": "750ml", "priceDeltaCents": 2500 }
    ],
    "dealId": null, "rating": 98,
    "desc": [
      "316 食品级不锈钢内胆，耐酸碱不易留味。",
      "真空双层结构，95℃ 热水 12 小时后仍高于 55℃。",
      "一键弹盖单手可开，杯口硅胶圈可拆洗。"
    ]
  },
  {
    "id": "p-1016", "title": "轻量缓震跑步鞋", "subtitle": "单只 218g，回弹中底",
    "categoryId": "cat-digital", "brand": "逐风",
    "keywords": ["跑步鞋", "运动鞋", "跑鞋", "缓震", "透气"],
    "priceCents": 26900, "originPriceCents": 39900, "sales": 1980,
    "tags": ["轻量缓震", "透气网面"], "emoji": "👟", "stock": 150,
    "specLabel": "规格", "specs": [
      { "id": "s-40", "label": "40 码", "priceDeltaCents": 0 },
      { "id": "s-42", "label": "42 码", "priceDeltaCents": 0 }
    ],
    "dealId": null, "rating": 95,
    "desc": [
      "超临界发泡中底，回弹率 75%，长距离跑不塌陷。",
      "单只 218g（42 码），透气网面适合夏季训练。",
      "橡胶大底加宽设计，湿地抓地更稳。"
    ]
  },
  {
    "id": "p-1017", "title": "护眼台灯 国 AA 级", "subtitle": "无频闪，五档色温",
    "categoryId": "cat-digital", "brand": "明砾",
    "keywords": ["台灯", "护眼灯", "学习灯", "阅读灯", "灯"],
    "priceCents": 15900, "originPriceCents": 22900, "sales": 1130,
    "tags": ["国 AA 级", "无频闪"], "emoji": "💡", "stock": 140,
    "specLabel": "规格", "specs": [
      { "id": "s-desk", "label": "桌面款", "priceDeltaCents": 0 },
      { "id": "s-clip", "label": "夹持款", "priceDeltaCents": -1000 }
    ],
    "dealId": null, "rating": 96,
    "desc": [
      "国 AA 级照度标准，中心照度 1200lux 以上。",
      "无可视频闪，五档色温 2700K–6000K 无极可调。",
      "触控调光 + 45 分钟定时休息提醒。"
    ]
  },
  {
    "id": "p-1018", "title": "20000mAh 移动电源", "subtitle": "双向快充，可上飞机",
    "categoryId": "cat-digital", "brand": "电小二",
    "keywords": ["移动电源", "充电宝", "快充", "充电", "电池"],
    "priceCents": 12900, "originPriceCents": 17900, "sales": 2410,
    "tags": ["20000mAh", "双向快充"], "emoji": "🔋", "stock": 260,
    "specLabel": "规格", "specs": [
      { "id": "s-20000", "label": "20000mAh", "priceDeltaCents": 0 },
      { "id": "s-30000", "label": "30000mAh", "priceDeltaCents": 6000 }
    ],
    "dealId": null, "rating": 94,
    "desc": [
      "20000mAh 大容量，可为手机完整充电约 4 次。",
      "双向 22.5W 快充，自充 4 小时可满。",
      "额定能量 74Wh，符合民航随身携带标准。"
    ]
  }
]
```

**既有 12 条商品需补齐 `brand` / `keywords`（`brand` 允许空串，`keywords` 必填 2–8 个）**，取值示例（其余同理，保证「车厘子 / 蓝莓 / 番茄 / 大米 / 花生油 / 挂面 / 酸奶 / 坚果 / 吐司 / 抽纸 / 洗衣凝珠 / 垃圾袋」以及「水果 / 牛奶 / 早餐 / 纸巾 / 清洁」等口语词均可被召回）：

| id | brand | keywords |
|---|---|---|
| p-1001 | 智利果园 | 车厘子, 樱桃, 大樱桃, 水果, 智利车厘子, 3J |
| p-1004 | 五常稻香 | 大米, 五常大米, 稻花香, 米, 新米, 东北大米 |
| p-1010 | 原木工坊 | 抽纸, 纸巾, 面巾纸, 纸, 家庭装 |
| p-1007 | 希腊农夫 | 酸奶, 希腊酸奶, 牛奶, 乳饮, 早餐 |

### 8.3 事件种子：注入规则与分布（★保证日榜 ≠ 周榜且都非空）

**注入时机与基准**：`mock-api.bootstrap()` 执行时，若 `sxg:meta.eventsSeededAt` 不存在 → 立即注入；种子时间戳一律以 `seedBase = bootstrap 时刻向下取整到分钟` 为基准，按固定偏移回推（**不使用 `Math.random`**）。

**时间偏移生成规则（确定性）**：对某个时段的第 k 条事件（k 从 0 开始，共 n 条）：
```
近 24h    ：offset = 1h  + k × (22h  / max(1, n − 1))
24–168h   ：offset = 25h + k × (142h / max(1, n − 1))
168–336h  ：offset = 169h + k × (166h / max(1, n − 1))
at = seedBase − round(offset 到整分钟)
```
同一条事件的 `qty` 与 `unitPriceCents` 由固定模式表给出（`qty` 按 `[1,2,3]` 循环，`unitPriceCents` = 该商品 `priceCents`）。

**过期重注入规则（必须实现）**：对 `search` 与 `deal` **各自独立**判断——
```
若 now − eventsSeededAt > 12 小时 且 该 kind 在「近 24 小时窗口」内的事件条数 === 0：
    删除该 kind 中所有 seed === true 的事件（用户事件一律保留）
    以最新 now 为 seedBase 重新注入，并更新 eventsSeededAt = now
```
理由：演示项目放置数天后，若不做重注入，日榜会变空、CR01-5 失败；而只要窗口内已有真实用户事件，就绝不重注入，避免污染统计。

**搜索事件分布（合计 181 条，落在 14 天内）**

| 关键词 | 归属商品 | 近 24h | 24–168h | 168–336h | 合计 |
|---|---|---|---|---|---|
| 保温杯 | p-1015 | **12** | 6 | 4 | 22 |
| 耳机 | p-1013 | 5 | **15** | 6 | 26 |
| 车厘子 | p-1001 | 4 | 10 | 5 | 19 |
| 抽纸 | p-1010 | 3 | 8 | 4 | 15 |
| 大米 | p-1004 | 3 | 6 | 4 | 13 |
| 台灯 | p-1017 | 2 | 6 | 3 | 11 |
| 跑步鞋 | p-1016 | 2 | 5 | 3 | 10 |
| 蓝莓 | p-1002 | 2 | 5 | 3 | 10 |
| 酸奶 | p-1007 | 2 | 4 | 3 | 9 |
| 坚果 | p-1008 | 1 | 4 | 2 | 7 |
| 移动电源 | p-1018 | 2 | 3 | 2 | 7 |
| 垃圾袋 | p-1012 | 1 | 3 | 2 | 6 |
| 洗衣凝珠 | p-1011 | 1 | 3 | 2 | 6 |
| 花生油 | p-1005 | 1 | 2 | 2 | 5 |
| 挂面 | p-1006 | 1 | 2 | 1 | 4 |
| 小番茄 | p-1003 | 1 | 2 | 1 | 4 |
| 降噪耳机 | p-1014 | 1 | 2 | 1 | 4 |
| 吐司 | p-1009 | 0 | 2 | 1 | 3 |

- 每条事件的 `resultCount` 取该关键词真实检索的命中数（注入时调用 `searchCatalog` 计算，禁止写死）；`productId` = 结果第 1 名；`topProductIds` = 前 5 名。
- **关键性质（QA 一眼可验）**：近 24h 第一名 = `p-1015 保温杯`（12 次），近 168h 第一名 = `p-1013 耳机`（5 + 15 = 20 次）→ **日榜第 1 ≠ 周榜第 1**。

**成交事件分布（约 90 条事件，件数为 metric）**

| 商品 | 近 24h 件数 | 24–168h 件数 | 168–336h 件数 | 周窗口合计 |
|---|---|---|---|---|
| p-1010 原木抽纸 24 包 | **18** | 5 | 4 | 23 |
| p-1004 五常大米 5kg | 4 | **22** | 8 | 26 |
| p-1001 智利车厘子 2 斤装 | 6 | 8 | 5 | 14 |
| p-1008 每日坚果 30 包 | 5 | 6 | 4 | 11 |
| p-1007 希腊风味酸奶 12 盒 | 4 | 5 | 3 | 9 |
| p-1013 无线蓝牙耳机 | 3 | 4 | 2 | 7 |
| p-1015 保温杯 500ml | 3 | 3 | 2 | 6 |
| p-1012 厨房垃圾袋 150 只 | 2 | 3 | 2 | 5 |
| p-1011 洗衣凝珠 52 颗 | 2 | 2 | 2 | 4 |
| p-1018 移动电源 20000mAh | 1 | 2 | 1 | 3 |
| p-1016 轻量缓震跑步鞋 | 1 | 2 | 1 | 3 |
| p-1017 护眼台灯 | 1 | 1 | 1 | 2 |

- 件数由 `qty` 累加得到：每件数拆成若干条事件（`qty ∈ {1,2,3}` 循环），事件总条数 ≈ 90。
- **关键性质**：近 24h 第一名 = `p-1010 抽纸`（18 件），近 168h 第一名 = `p-1004 大米`（4 + 22 = 26 件）→ **日榜第 1 ≠ 周榜第 1**。

### 8.4 种子数据必须支持的断言（S2 需在 `tools/validate.mjs` 落地）

1. `rankBySearch(SEED_SEARCH_EVENTS, 'day', now, products).length > 0` 且 `'week'` 同样 `> 0`；成交榜同理。
2. `rankBySearch(..., 'day', ...)[0].productId !== rankBySearch(..., 'week', ...)[0].productId`；成交榜同理。
3. `rankBySearch(day)[0].metric === 12` 且 `rankBySearch(week)[0].metric === 20`（对应 p-1015 与 p-1013）。
4. `rankByDeal(day)[0].metric === 18`（p-1010）且 `rankByDeal(week)[0].metric === 26`（p-1004）。
5. 每条成交事件的 `unitPriceCents === 对应商品 priceCents`。
6. 所有种子事件 `seedBase − 336h ≤ at ≤ seedBase`。
7. 榜单长度 `=== min(10, 有事件的商品数)`，且 `rank` 严格为 `1..n` 连续整数。
8. **确定性**：对同一输入连续调用两次 `searchCatalog` 与 `rankBySearch`，返回结果深度相等。

---

## 9. 新增字段与模块清单

### 9.1 Product 扩展字段（追加到 `SEED_PRODUCTS`，18 条全量）

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `brand` | string | 是（可为空串） | 归一化后长度 ≤ 10；参与召回档位 E |
| `keywords` | string[] | 是 | 长度 2–8；每个词归一化后长度 2–10；不得与其他商品重复雷同到产生误导（同款不同规格可共用） |

### 9.2 `src/js/core/search.js`（新增，★纯逻辑：禁止 window/document/localStorage）

```
export function normalizeText(input)                     // -> string          §5.1
export function normalizeChars(input)                    // -> string（与输入等长）§5.2
export function buildDictionary(products)                // -> string[]        §5.4
export function tokenize(normalizedQuery)                // -> string[]        §5.4
export function levenshtein(a, b)                        // -> number          §5.4
export function diceCoefficient(a, b)                    // -> number  0..1    §5.4
export function similarity(a, b)                         // -> number  0..1    §5.4
export function windowSimilarity(query, field)           // -> number  0..1    §5.4
export function simThreshold(normalizedQuery)            // -> 0.5 | 0.6       §5.4
export function scoreProduct(product, ctx)               // -> { score, base, matchedFields[], bestField }
                                                         //    ctx = { normalized, tokens, dictionary, categoryName }
export function searchCatalog(products, query, options)  // -> { list, total, normalized, tokens, elapsedMs, truncated }
                                                         //    list: [{ product, score, base, matchedFields, highlights }]
                                                         //    options = { sort='relevance', dealHeat=new Map(), limit=100, now }
export function highlightRanges(text, query)             // -> { ranges: [[start,end],...], text }   §5.8
export const SEARCH_LIMITS = { MAX_RESULTS: 100, PAGE_SIZE: 12, SUGGEST_MAX: 6, HISTORY_MAX: 10, RANK_LIMIT: 10 };
```

- `searchCatalog` 内部自测耗时：`const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();` … 结束时取差值 `Math.round()`。
- `sort` 取值 `relevance` / `price-asc` / `price-desc` / `sales`；非 `relevance` 时 `score` 仍计算并返回（卡片照常显示匹配度），只是排序依据改变。

### 9.3 `src/js/core/ranking.js`（新增，★纯逻辑）

```
export function windowRange(win, now)                    // -> { start, end }   win: 'day'|'week'   §7.2
export function inWindow(at, range)                      // -> boolean
export function aggregateSearch(events, range)           // -> [{ productId, metric, top5Hits, lastAt }]  §7.3
export function aggregateDeal(events, range)             // -> [{ productId, metric, amountCents, lastAt }]
export function rankBySearch(events, win, now, products, limit = 10)
                                                         // -> [{ rank, productId, metric, top5Hits }]
export function rankByDeal(events, win, now, products, limit = 10)
                                                         // -> [{ rank, productId, metric, amountCents }]
export function dealHeatMap(events, now, products)       // -> Map<productId, qty>（固定近 7 天，供 §5.6 第 3 级排序）
export function hotKeywords(events, range, limit = 6)    // -> [{ keyword, count, lastAt }]（按 count 降序 → lastAt 降序 → 字典序升序）
export function fallbackRankList(products, limit = 10)   // -> [{ rank, productId, metric: sales, isFallback: true }]
```

`rankBySearch` / `rankByDeal` 必须接受 `products` 以便执行并列比较的第 3、4 级（销量、价格）；`products` 中查不到的商品直接跳过。

### 9.4 `src/js/core/constants.js` 新增（追加，不改既有键）

```
ROUTE_NAMES.search = 'search'
ROUTE_TABLE += { name:'search', pageId:'page-search', path:'/search', file:'search.js',
                 title:'{q} · 搜索 · 双休购物', requiresAuth:false, guestOnly:false }
STORAGE_KEYS.searchHistory = 'sxg:search-history'
STORAGE_KEYS.searchEvents  = 'sxg:events:search'
STORAGE_KEYS.dealEvents    = 'sxg:events:deal'
SEARCH_SORTS = [{key:'relevance',label:'综合'},{key:'price-asc',label:'价格 ↑'},
                {key:'price-desc',label:'价格 ↓'},{key:'sales',label:'销量'}]
SEARCH_RULES = { SIM_THRESHOLD:0.6, SIM_THRESHOLD_SHORT:0.5, SHORT_QUERY_LEN:2,
                 MIN_TOKEN_RATIO:1/3, MAX_HIGHLIGHTS:8, HIGHLIGHT_MAX_COVERAGE:0.5,
                 RELAXED_THRESHOLD:0.35, RELAXED_DICE:0.2, EVENT_DEDUPE_MS:3000,
                 MAX_SEARCH_EVENTS:2000, MAX_DEAL_EVENTS:1000, SEED_STALE_MS:12*3600*1000 }
RANK_KINDS = { search:'search', deal:'deal' }
RANK_KIND_LABELS = { search:'最近高频搜索榜', deal:'最近高频成交榜' }
RANK_WINDOWS = { day:'day', week:'week' }
RANK_WINDOW_LABELS = { day:'日榜', week:'周榜' }
RANK_LIMIT = 10
FALLBACK_HOT_KEYWORDS = ['耳机','车厘子','保温杯','抽纸','台灯','跑步鞋','大米','酸奶']
FIELD_LABELS.hit = { name:'商品名', keywords:'关键词', tags:'标签', brand:'品牌',
                     category:'分类', description:'描述' }
MESSAGES.search = {
  placeholder:'搜索商品，如：耳机', submit:'搜索', emptyQuery:'请输入搜索关键词',
  invalidQuery:'请输入有效的搜索关键词', hotPrefix:'热门：', historyPrefix:'历史：',
  clearHistory:'清空', clearHistoryConfirm:'确定清空搜索历史？', historyCleared:'搜索历史已清空',
  resultMeta:'找到 {total} 件商品 · 用时 {elapsed}ms', searching:'正在搜索…',
  noResult:'没有找到「{q}」相关的商品', noResultSub:'换个说法试试，或看看大家都在搜',
  related:'相近商品', relatedSub:'没有完全匹配的词，你可能想找', hotThisWeek:'本周热销',
  resetKeyword:'清空关键词重新搜索', loadMore:'加载更多（还剩 {n} 条）', allLoaded:'已显示全部 {total} 条结果',
  rankEmpty:'暂无{win}统计，先看看热销商品', metricSearch:'搜索 {n} 次', metricDeal:'成交 {n} 件',
  metricSales:'累计销量 {n}', suggestCount:'{n} 件商品', hitPrefix:'命中：', matchRate:'匹配度 {n}%'
}
```

### 9.5 `src/js/api/mock-api.js` 新增方法

```
export async function searchProducts(q, opts = {})
   // opts = { sort='relevance', page=1, pageSize=12 }
   // -> ok({ query, normalized, tokens, list, total, page, pageSize, hasMore, elapsedMs, truncated, relaxed })
   // 失败：fail(SEARCH_QUERY_REQUIRED | SEARCH_QUERY_TOO_LONG)
   // 副作用：仅当 page===1 && sort==='relevance' 且通过 3 秒去重 → 落 1 条 searchEvent
export async function getSearchSuggest(q, limit = 6)     // -> ok([{ word, count, type }])
export async function getRanking(kind, win, limit = 10)
   // -> ok({ kind, window, list:[{ rank, productId, metric, metricUnit, isFallback, product }], fallback })
export async function getHotKeywords(limit = 6)          // -> ok([{ keyword, count }])；近 7 天聚合，空则取 FALLBACK_HOT_KEYWORDS
export async function recordSearchEvent(params)          // 内部使用，也导出以便测试
export async function recordDealEvent(params)            // createOrder 内部使用
export async function getSearchEvents(opts = {})         // -> ok([...])  opts={ window:'day'|'week'|'all' }
export async function getDealEvents(opts = {})
export function getSearchHistory()                       // -> [{ k, n, at }]（同步，纯 storage 读，含损坏容错）
export function pushSearchHistory(keyword)               // 同步；去重、置顶、截断到 10
export function clearSearchHistory()                     // 同步
export const __seed = { …, SEED_SEARCH_EVENTS, SEED_DEAL_EVENTS }
```

`createOrder` 必须在订单写入成功后追加：对每个订单行调用一次 `recordDealEvent({ productId, qty, unitPriceCents: line.priceCents, orderId, at: createdAt })`；`clearDemoData()` 必须一并清空 3 个新键。

### 9.6 页面与样式

| 文件 | 变更 |
|---|---|
| `src/js/pages/home.js` | **重写**：`export function render()` / `export function mount(view, params, ctx)`（签名与既有页面一致）；只渲染本文件 §3.2/§3.3 的区块，删除 01 号文档 §3.5 旧首页的六个区块（欢迎区/分类快捷入口/周末特惠专区/服务承诺条/推荐网格/搜索框以外的营销区） |
| `src/js/pages/search.js` | **新增**：同签名；读取 `params.query`（`q`/`sort`/`page`），渲染 §6 的区块；联想面板与首页共用 `mountSearch()`（可放在 `pages/search.js` 内导出，或放 `components/field.js` 内——**只能二选一，不得两处各写一份**） |
| `src/js/pages/category.js` | 微调：搜索框提交改为跳 `#/search?q=`，删除 `?q=` 的结果态分支（调整点 A9） |
| `src/styles/pages.css` | 追加 `.home-hero`、`.home-brand`、`.home-search`、`.chip-row`、`.chip`、`.suggest-panel`、`.rank-block`、`.rank-list`、`.rank-row`、`.rank-badge`、`.page--search`、`.result-card`、`.result-meta`、`.sort-bar`、`mark.hl` 的样式（**不新增样式文件**） |
| `src/styles/responsive.css` | 追加：`≥1024px` 时 `.home-search` 宽 `--search-max: 640px` 居中、`.rank-grid` 双列（6/12 + 6/12）；`768–1023px` 单列、搜索框 `min(100% − 48px, 560px)` |
| `src/styles/tokens.css` | 追加 1 个令牌 `--search-max: 640px`（其余全部复用既有令牌，不新增颜色） |

### 9.7 路由登记

`ROUTE_TABLE` 中 `search` 行必须插在 `category` 与 `product` 之间；`requiresAuth: false`、`guestOnly: false`；`pageId: 'page-search'`（对应 `<main id="view" class="page page--search">`）；`title` 支持函数形式 `(params, query) => (query.q ? query.q + ' · 搜索 · 双休购物' : '搜索 · 双休购物')`。TabBar 五项**不变**（搜索是首页的一部分，不占用 Tab 位）。

---

## 10. 需求覆盖自检

### 10.1 需求矩阵（R11′、R15、R16、R17）

| ID | 需求 | 覆盖位置 | 设计层面的保障 |
|---|---|---|---|
| **R11′** | 主页 = 搜索引擎模式（修订自 R11：删除首页周末特惠与倒计时） | §3 全部；§2 调整点 A3/A4/A15 | 极简顶栏 + 一行品牌语 + 视觉中心搜索框 + 热门/历史 chips + 双榜；§3.1 给出七条可判定标准（禁止清单 + 居中与尺寸 + 首屏无媒体块 + 可点击元素上限 + chips 至多两行）；周末特惠移至分类页与商品详情页承载 |
| **R15** | 文本模糊检索（第一版核心功能） | §4 全流程；§5 算法；§6 结果页 | `normalizeText` → `tokenize`（2-gram + 词典词）→ 6 字段召回 → 8 档打分 → 全序排序 → 高亮；错别字经 `windowSimilarity` 兜底召回（§5.9 示例 2）；无结果时放宽检索 + 热门词 + 热销三重兜底，绝不空白 |
| **R16** | 双榜推荐（日榜 + 周榜） | §7；§3.2/§3.3 榜单区块 | 搜索榜 + 成交榜各自独立切换日/周；榜单条目含名次徽标（前三金银铜）、商品名、价格、度量值；点条目跳商品详情；§7.5 空榜兜底保证任何时刻都非空 |
| **R17** | 搜索与成交行为可统计 | §7.1 事件模型；§9.5 写入时机 | `searchEvents` / `dealEvents` 落库后聚合出榜，禁止写死数组；搜索事件在 `searchProducts` 内落库（含 3 秒去重与 page/sort 门槛），成交事件在 `createOrder` 内逐行落库；CR01-7 可通过「搜索若干次后回首页看计数变化」验证 |

### 10.2 CR-01 §七 验收点逐条映射

| ID | CR-01 期望 | 本文件的设计条款（S4 按此验证） |
|---|---|---|
| CR01-1 | 无 Banner / 无分类宫格，搜索框视觉中心，页面「简单」 | §3.1 S1–S7 七条硬指标；§3.2/§3.3 布局骨架；§2 调整点 A3/A15（旧六个区块全部删除） |
| CR01-2 | 首页输入「耳机」→ 结果页 ≥1 条耳机类商品，按匹配度降序 | §5.9 示例 1（p-1013 = 100 分、p-1014 = 100 分，按销量降序）＋ §8.2 新增商品 p-1013/p-1014 及其 keywords；§6.5 信息条展示命中数与耗时 |
| CR01-3 | 输入错别字「耳击」→ 仍能召回耳机类商品 | §5.4 `windowSimilarity` + §2 裁定 2（短查询阈值 0.5）；§5.9 示例 2（p-1013/p-1014 各得 50 分） |
| CR01-4 | 输入乱码「zzzzqqqq」→ 展示「相近商品」或热门词兜底，不得空白 | §4.6 空态（五要素）；§6.6 放宽检索（T′ = 0.35、Dice ≥ 0.20）→ 全空则「本周热销」Top 6；§8.3 FALLBACK_HOT_KEYWORDS |
| CR01-5 | 切换日榜 / 周榜 → 内容不同且均非空；前三名有徽标 | §7.2 窗口口径（24h / 168h）；§8.3 种子分布（搜索榜日榜第 1 = p-1015、周榜第 1 = p-1013；成交榜日榜第 1 = p-1010、周榜第 1 = p-1004）；§7.4 徽标规格；§7.5 空榜兜底 |
| CR01-6 | 榜单条目点击 → 跳对应商品详情，商品 ID 一致 | §7.4 整行 `<a href="#/product/{productId}">`；§3.4 钩子 `data-product-id`；§7.6 第 5 条（条目商品来自快照联表） |
| CR01-7 | 搜索若干次后回首页 → 搜索榜计数变化（证明是聚合而非硬编码） | §7.1 写入时机（page=1 且 sort=relevance、3 秒去重）；§9.5 `searchProducts` 内部落事件；§11 检查项 12 |
| CR01-8 | 360px 与 1280px 下首页布局正确、无横向滚动 | §3.1 S3/S4/S7；§3.2/§3.3；§9.6 responsive.css 追加规则；§11 检查项 17 |
| CR01-9 | 未登录可浏览首页与搜索页，点加购才要求登录 | 路由表 `requiresAuth:false`（§9.7）；§2 调整点 A2；§3.6 成功/禁用态；§6.4 加购按钮走 01 §5.5 守卫 |

---

## 11. 验收清单（给 QA）

每条均为「前置 → 操作 → 期望」，可独立执行；禁止纸面评审。

1. **CR01-1 首页简单性** ｜ 前置：清空 localStorage 后打开 `#/` ｜ 操作：检查 DOM 与首屏 ｜ 期望：不存在 `[data-role="banner"]`/`[data-role="countdown"]`/`[data-role="category-shortcut"]`/`[data-role="weekend-deals"]`/`[data-role="delivery-promise"]`/`[data-role="recommend-grid"]`；`#view` 内第一个 `<form>` 是搜索表单；360×640 首屏内高度 ≥64px 的媒体块数量为 0；首屏可点击元素 ≤ 20。
2. **搜索框视觉中心** ｜ 前置：视口 1280px ｜ 操作：测量搜索框 ｜ 期望：宽度 640px（±2px）、左右外边距差值 ≤ 2px；下方 chips 为单行；`≥1024px` 时两个榜单左右并排（各约占一半宽），768px 时上下堆叠。
3. **CR01-2 关键词检索** ｜ 前置：首页 ｜ 操作：输入「耳机」回车 ｜ 期望：跳 `#/search?q=耳机&sort=relevance&page=1`；信息条形如「找到 N 件商品 · 用时 Xms」；结果 ≥ 2 条且前两条为 p-1013、p-1014（销量降序）；标题中「耳机」二字被 `<mark class="hl">` 包裹。
4. **CR01-3 错别字召回** ｜ 前置：首页 ｜ 操作：输入「耳击」回车 ｜ 期望：仍返回 p-1013 与 p-1014（匹配度约 50%），**不得出现 0 结果**；标题有 `<mark>` 高亮（窗口命中「耳机」）。
5. **CR01-4 乱码兜底** ｜ 前置：首页 ｜ 操作：输入「zzzzqqqq」回车 ｜ 期望：显示「没有找到「zzzzqqqq」相关的商品」+ 热门词 chips + 一个「相近商品」或「本周热销」区块（6 条商品卡），页面无空白区块；「清空关键词重新搜索」按钮可用。
6. **打分确定性** ｜ 前置：Node 环境 ｜ 操作：对同一 `products` 快照连续调用 `searchCatalog(products, '耳机')` 两次并深比较 ｜ 期望：两次结果的 `list` 顺序、每条 `score`、`matchedFields` 完全一致。
7. **打分档位正确性** ｜ 前置：Node 环境 ｜ 操作：断言 `scoreProduct(p-1013, ctx('耳机')).score === 100`；`ctx('耳击')` 时 `=== 50`；对仅有 keyword「蓝牙耳机」的构造商品输入「无线耳机」时期望 `base === 58`（分词档 r = 0.5） ｜ 期望：三条断言全部通过。
8. **相似度函数边界** ｜ 前置：Node 环境 ｜ 操作：断言 `levenshtein('耳击','耳机') === 1`、`similarity('耳击','耳机') === 0.5`、`windowSimilarity('耳击','无线蓝牙耳机 半入耳式') === 0.5`、`diceCoefficient('abc','abc') === 1`、`similarity('','') === 0` ｜ 期望：全部通过。
9. **归一化与高亮索引** ｜ 前置：Node 环境 ｜ 操作：断言 `normalizeText(' 无线 耳机！ ') === '无线 耳机'`、`normalizeChars('ＡB！c').length === 4`；`highlightRanges('无线蓝牙耳机 半入耳式','耳机')` 的区间切出的子串恰为「耳机」 ｜ 期望：全部通过，且区间下标可直接用于原文切片。
10. **提交前置校验** ｜ 前置：首页 ｜ 操作：输入框留空点「搜索」；再输入「。。。」点「搜索」 ｜ 期望：两次都不跳转，分别显示「请输入搜索关键词」与「请输入有效的搜索关键词」，且 `sxg:events:search` 事件数不变。
11. **搜索历史策略** ｜ 前置：清空 localStorage ｜ 操作：依次搜索「耳机」「车厘子」「耳机」→ 回首页 ｜ 期望：历史显示「耳机」（置顶，只一条）+「车厘子」共 2 条；再次搜索第 11 个不同词后仍只有 10 条且最旧的被丢弃；点「清空」→ 确认后历史区整行隐藏并 Toast「搜索历史已清空」。
12. **CR01-7 事件聚合** ｜ 前置：记录首页搜索榜当前第一名及其度量值 ｜ 操作：连续搜索 3 个窗口内从未出现过的词（如「挂面」「吐司」「小番茄」各一次）→ 回首页看日榜 ｜ 期望：对应商品的度量值 +1（或新商品进入榜单），证明榜单来自事件聚合；重复搜索同一个词（3 秒内）计数不增加。
13. **CR01-5 双榜差异** ｜ 前置：清空 localStorage 后首次打开首页 ｜ 操作：分别观察搜索榜与成交榜的日榜、周榜 ｜ 期望：搜索榜日榜第 1 为保温杯（搜索 12 次）、周榜第 1 为耳机（搜索 20 次）；成交榜日榜第 1 为原木抽纸（成交 18 件）、周榜第 1 为五常大米（成交 26 件）；四组榜单均非空，前三名有金/银/铜徽标。
14. **榜单切换互不干扰** ｜ 前置：首页 ｜ 操作：把搜索榜切到「周榜」，再单独把成交榜切到「周榜」，然后只把搜索榜切回「日榜」 ｜ 期望：三个动作各自只刷新目标榜单（另一榜单不出现骨架闪烁）；刷新页面后两个榜单都回到「日榜」。
15. **CR01-6 榜单跳转** ｜ 前置：首页榜单 ｜ 操作：点搜索榜第 1 名条目，用返回键回首页后点成交榜第 3 名条目 ｜ 期望：两次都进入 `#/product/{该条目 data-product-id}`，详情页商品与榜单条目一致；整行是 `<a>`，可用键盘 Tab 聚焦并回车打开。
16. **成交事件落库** ｜ 前置：用 `13800138000 / Sxg12345` 登录（资料已完成）｜ 操作：加购 p-1010 ×2 → 结算 → 提交订单 → 回首页看成交榜日榜 ｜ 期望：`sxg:events:deal` 新增事件且 `unitPriceCents === 3990`；若 p-1010 原本就是日榜第 1，其度量值 +2。
17. **CR01-8 双端布局** ｜ 前置：浏览器视口依次设为 360 / 480 / 768 / 1024 / 1280px ｜ 操作：逐个访问 `#/` 与 `#/search?q=耳机` ｜ 期望：所有组合下 `document.documentElement.scrollWidth <= window.innerWidth`；`≥1024px` 两榜单并排、`<1024px` 上下堆叠；搜索框移动端全宽、桌面端 640px 居中。
18. **CR01-9 免登录浏览** ｜ 前置：清空 localStorage、未登录 ｜ 操作：访问 `#/`，执行搜索，点结果卡片进详情，点结果卡片的「加入购物车」 ｜ 期望：前四步全部正常（可浏览、可搜索、可看详情）；点加购时跳 `#/login?redirect=…` 并 Toast「请先登录」；登录成功后回到原先的搜索页且 `q` 不变。
19. **全站单一检索实现** ｜ 前置：分类页 ｜ 操作：在分类页搜索框输入「耳机」回车 ｜ 期望：跳转 `#/search?q=耳机&sort=relevance&page=1`（**不是** `#/category?q=耳机`），结果与首页搜索完全一致；分类页不再出现「搜索结果」态。
20. **可访问性** ｜ 前置：桌面端 1024px ｜ 操作：只用键盘走「首页输入 → ↓ 选择联想项 → Enter → 结果页 Tab 到排序条 → 切换到销量 → Tab 到结果卡片 → 回车打开详情」；再对榜单用 `←`/`→` 切换日榜周榜 ｜ 期望：全程焦点可见（2px 主色焦点环）；联想面板有 `role="listbox"`/`role="option"` 与 `aria-activedescendant`；榜单窗口按钮为 `role="tab"` 且 `aria-selected` 正确；无浏览器原生 `alert` 弹窗。
