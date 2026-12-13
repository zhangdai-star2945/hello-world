# 质检报告 · CR-02 商品展示页补全（独立验收）

> 质检员：**I**（独立代码质检员 / 测试架构师）｜工作区：C:/shuangxiugou/工程
> 立场：**不采信 E/F/G/H 的自述与文档结论**，只记录我自己能复现的证据；不修改任何业务代码。
> 本报告全部结论来自本次会话中真实执行的命令与真实浏览器（Headless Chrome 152.0.7977.83 + CDP）观测。
> 证据目录：.qa-i/（截图、线框、e2e-report.json、cr02-extra-report.json）｜报告人自建工具：tools/cr02-extra.mjs

---

## 交接摘要（给主代理）

**结论：有条件可交付。** 功能面几乎全部达成（CR02-1..14 中 13 条通过、1 条部分通过），**无横向溢出、无控制台错误、无 XSS、无重复 id、五套既有测试全绿（161 + 107 + 23 场景 + 81 + 30）**；但存在 **1 个 P1 数据丢失**、**2 个 P2 需求/呈现缺陷**、**3 个 P3**。

- **P0 = 0，P1 = 1，P2 = 2，P3 = 3**（另 2 项"观察项"不单独计级）。
- **CR02-1..14 通过率：13/14 完全通过，1 条部分通过（CR02-7）**；E 的 34 条细化清单中 A29 的前置条件在当前实现下不可达（已用更严格的替代路径验证同一目标）。
- **最需立刻修的 3 件事**：
  1. **QA-CR02-01（P1，数据丢失）**：`SCHEMA_VERSION` 由 2 升到 3，会让**所有既有 v2 用户的注册账号被演示账号覆盖清空**（购物车/订单键残留成孤儿数据）。这是 CR-02 的版本号变更在真实用户机上**必然触发**的路径。定位 `src/js/api/mock-api.js:892-910` + `:928-932`。
  2. **QA-CR02-02（P2，主代理疑点 2 已确认为真）**：390px 商品详情「猜你喜欢」卡片的 `.product-card__meta` 是 `flex-wrap: nowrap` + `min-width: 0`，子项被压缩后**文本按字符断行**，渲染成主代理看到的「已售 142 / 0 / 596 条评 / 价」。根因是 G 只给 `.page--category` 补了 `flex-wrap: wrap`（pages-catalog.css:212），**漏了 `.page--product`**。
  3. **QA-CR02-03（P2，验收点不可证明）**：CR02-7 要求「切换 SKU → 价格**与库存**同步变化」，但 18 件商品**全部** `skuGroups` 内各选项库存相同，唯一有差异的 p-1014 是 90/0 且 0 库存项被禁用 → 库存联动无法在界面上观测，该验收点目前**不可举证**。
- **G 声称已修复的两处，我确认真的修好了**：数量步进器实测 **138×46 px / inline-flex / 横排无重叠**（原 644×150 错位空框消失）；分类页加购钮与**全部文本节点及价格/信息行容器盒零相交**，折扣「折」字完整未被裁切。
- **H 声称已修复的两处，我确认真的修好了**：「编辑」按钮点击后变「完成」且页面根带 `.is-editing`；行内数量控件实测为 `.qty-stepper.qty-stepper--sm` 114×38 px。
- **主代理 4 个疑点结论**：疑点1 **不成立**（Tab 条是可横向滚动容器，非裁切）；疑点2 **成立**（真实缺陷）；疑点3 **不成立**（几何证明零重叠）；疑点4 **不成立**（面板可达），但记录 1 条 P3（侧栏 1943px 且 sticky 实际失效）。

---

## 质检范围与方法

### 环境
| 项 | 值 |
|---|---|
| OS / Shell | Windows（pwsh 7）｜Node **v24.19.0**（全程用 node，未改执行策略） |
| 浏览器 | Google Chrome **152.0.7977.83**（headless=new + CDP，非纸面评审） |
| 静态服务 | `node server.mjs`，PORT=5199（为对齐验收命令 --port 5199 起在同端口） |
| 数据隔离 | 每个场景先 `localStorage.clear()` 再整页重载（用唯一 ?t= 强制重载；SPA 只改 hash 不会重载文档） |
| 演示账号 | 13800138000 / Sxg12345、13900139000 / Sxg12345 |

### 实际执行的命令清单（全部真实跑过，退出码为实测）

    # 1) 既有五套（CR02-14 要求）
    node tools/validate.mjs        -> 全部通过：161 项断言，0 失败           EXITCODE=0
    node tools/qa-extra.mjs        -> 对抗性断言：107 项全部通过，0 失败      EXITCODE=0
    node tools/e2e-render.mjs --port 5199 --cdp 9550 --out .qa-i
                                   -> 全部 23 个场景通过                     EXITCODE=0
    node tools/attack.mjs  --port 5199 --cdp 9461 --out .qa-i
                                   -> 浏览器对抗检查 81 项全部通过            EXITCODE=0
    node tools/attack2.mjs --port 5199 --cdp 9462 --out .qa-i
                                   -> 定向补测 30 项全部通过                  EXITCODE=0

    # 2) 我自己写的对抗性套件（本次交付物之一，零依赖，可独立运行）
    node tools/cr02-extra.mjs --port 5199 --cdp 9560 --out .qa-i
                                   -> 145 项，通过 141，失败 4                EXITCODE=1
                                      （4 项失败全部是真实缺陷，见"缺陷清单"）

    # 3) 我另写的临时探针（只读证据，不修改业务代码；交付前已清理）
    .qa-i/mig.mjs      版本 2 -> 3 迁移的伪 localStorage 复现
    .qa-i/sku.mjs      18 件商品 SKU 库存矩阵
    .qa-i/diag.mjs     CDP 诊断：登录持久性 / 面包屑 aria / Tab URL / TabBar
    .qa-i/focus.mjs    CDP 焦点探针：满车截图 / 失效区注入 / 行盒测量 / sticky 扫描 / 抽屉
    .qa-i/mini.mjs     CDP：移动端空态 / 抽屉 0 命中 / 1023->1280 断点
    .qa-i/mini2.mjs    CDP：确认收货 UI 流转 / 抽屉打开时重复 id / 移动端正向筛选
    .qa-i/mini3.mjs    CDP：吸底栏可见性与可访问性 / 卡片行盒 CSS 溯源

    # 4) 静态审查
    全仓正则扫描 TODO/FIXME/待补/敬请期待/lorem/console.log
    import 完整性扫描（47 个模块：相对路径 + .js 后缀 + 目标文件存在）
    index.html 外链扫描 / core 与 api 的 Node 纯净性（删掉 window/document/localStorage 后 import）
    git diff 逐文件核对（pages.css 是否被动、各角色是否越界改文件、既有断言是否被删改）

### 我的方法与"反自述"设计
1. **一切用真实浏览器 + 真实几何数据**：把"看起来正常"全部换成 `getBoundingClientRect()`、`scrollWidth/clientWidth`、`getComputedStyle()`、`Range.getClientRects()` 的数值，并配合 read_image 亲眼复核截图。
2. **对上游自述做反向验证**：E/F/G/H 的每条关键声称都写成一条**可能失败**的断言。我的 cr02-extra 第一版 91 项里失败 21 条，逐条追查后 **17 条是我自己断言写错**（选择器 / Windows 动态 import / API 是 async / 统计键名），只有 **4 条**收敛为真实缺陷——全过程记录在"对抗性测试记录"。
3. **不修改任何业务代码**：本次唯一新增文件是 tools/cr02-extra.mjs（任务指定交付物）。

---

## CR02-1..14 核验表

| ID | 结论 | 证据（命令 / 输出片段 / 截图坐标 / 代码位置） |
|---|---|---|
| **CR02-1** 分类树 | **通过** | 1280px `[data-role="category-tree"]` 可见、19 个 `[data-category-id]` 节点、含「全部商品」、当前项 `aria-current="true"`。点「生鲜果蔬」→ location.hash 由 #/category 变 #/category/cat-fresh，网格由 12 条变 3 条（id 集合完全不同），被点项 aria-current 变为「生鲜果蔬」。截图 .qa-i/category-desktop.png（左栏 x≈40–172，y≈120–1080） |
| **CR02-2** 品牌+价格筛选 / 已选 chips / 清空 | **通过** | 1280px：勾「声阔」→ `[data-role="result-count"]` 由「共 18 件商品」变「筛选后共 2 件商品」，网格 2 张、chips=[品牌：声阔×]、URL #/category?brands=%E5%A3%B0%E9%98%94；再点「100–200 元」→ 只剩 data-product-id="p-1013"、chips 2 枚、URL 追加 &price=10000-20000。点 `[data-action="clear-filters"]` → chips hidden=true、网格回第 1 页 12 条、URL 无 brands=/price=。390px 抽屉：「查看 2 件商品」→ 应用后 grid=2、chip 1 枚、`[data-role="filter-count"]` 角标=1 |
| **CR02-3** 价格排序单调 + URL | **通过** | 点「价格 ↑」→ URL #/category?sort=price-asc，页面 `[data-role="price-current"]` 取数转分：1290,1590,1990,2590,3990,3990… 单调不减；「价格 ↓」→ 49900,26900,19900,15900,12900,11900… 单调不增。数据层全 18 条同样单调（A17/A18）。排序条 5 项（多出「新品」，A19 验证 sort=new 按 listedAt 降序） |
| **CR02-4** 翻页 / 加载更多 + URL page | **通过** | 1280px 分页器 `[data-action="page"]`：上一页(disabled) 1(disabled) 2 下一页；点「2」→ URL #/category?page=2、网格 12→6 条、与第 1 页**零交集**、下一页.disabled=true、`[aria-current="page"]` 文本=「2」。390px：`[data-role="load-more"]` 文案「加载更多（还剩 6 件）」→ 点击后 12→18 条、文案变「已显示全部 18 件商品」、URL #/category?page=2 |
| **CR02-5** 造无结果 → 空态不白屏 | **通过** | 1280px 与 390px 直接打开 #/category?brands=声阔&price=0-5000 → #app.innerHTML.length=21125（未白屏），`[data-role="empty-state"]` 可见，文本「没有符合当前筛选条件的商品 / 试着减少筛选条件，或看看全部商品 / 清空筛选条件」，网格 0 条，分页器与加载更多均不显示，无脏文本；点主按钮后网格恢复第 1 页 12 条、URL 参数清空。截图 .qa-i/probe-390-empty.png |
| **CR02-6** 面包屑 + 缩略图 + ←/→ | **通过** | `[data-role="breadcrumb"]`（nav aria-label="面包屑"）4 项：首页 › 数码家电 › 主动降噪 › 无线蓝牙耳机 半入耳式；末项 li 内是 span.breadcrumb__current[aria-current="page"]、**不是链接**（lastIsLink=false）。缩略图 4 张，点第 3 张 → `[data-role="gallery"]` 的 data-index="2"、第 3 张 aria-pressed="true"；聚焦图集按 → → data-index="3"，按 ← → "2" |
| **CR02-7** SKU 联动 | **部分通过** | 价格联动 OK：p-1013 标准版→降噪版，`[data-role="price-current"]` ¥199.00 → **¥279.00**（+¥80.00），选中项 aria-checked="true"、class 含 sku-option is-selected；缺货「月光白」disabled=true + 文案「月光白缺货」+ focus() 后 document.activeElement 不变（真不可聚焦），点击它价格不变；数量夹取也随 SKU（p-1014 输 999 → 夹到 **90**，Toast「库存不足，仅剩 90 件」）。**库存联动 不通过**：见 QA-CR02-03 |
| **CR02-8** 数量步进器 | **通过** | `[data-role="qty-stepper"]` 外框 **138×46 px**（A14 要求 ≤200×56），display:inline-flex、flex-direction:row；三控件几何 −(605,564 44×44) / 输入(649,564 48×44) / +(697,564 44×44)，依次相接、**零重叠**。点 + 两次 → 3，点 − 三次 → 1 且 −.disabled=true；手输 999 → 夹到 99 + Toast「库存不足，仅剩 99 件」；手输 abc → 回弹 1 |
| **CR02-9** 下部 Tab | **通过** | 4 个 `[role="tab"]`（商品详情 / 规格参数 / 售后服务 / 用户评价(1,369)）。点「用户评价」→ `[data-role="rating-bars"]` 5 行 + `[data-role="review-list"]` 6 条 + URL 变 #/product/p-1013?tab=reviews；点「规格参数」→ table 7 行、th[scope="row"] 7 个、URL ?tab=params；切回「商品详情」→ URL 中 tab 参数被移除；直接打开 ?tab=reviews 仍停在评价 Tab（URL 可复制还原） |
| **CR02-10** 390px 吸底栏不遮挡 | **通过** | `[data-role="product-action-bar"]`：position:fixed、bottom:0px、rect {x:0,y:788,w:390,h:56}。scrollY=1622 == maxScroll=1622（确实滚到底）；最后一块内容 SECTION.section 底边 **772 ≤ 吸底栏顶边 788**（不遮挡，余 16px）；该页 TabBar visible=false；documentElement.scrollWidth - innerWidth = 0。截图 .qa-i/probe-product-390-bottom.png |
| **CR02-11** 购物车 | **通过** | 3 个 `[data-role="shop-group"]`（囤货超市·共 3 件 / 数码运动旗舰店·共 1 件 / 洁净生活馆·共 2 件），Σ 组内 .cart-line = 3 = 总行数。全不选 → 「已选 0 件 / 合计 ¥0.00 / 去结算(0)」且 `[data-action="checkout"]`.disabled=true；重新全选 → 3 件 ¥437.90；单行取消 → 1 件 ¥39.90。**整数分核对**：Σ(priceCents×qty) = **51770** == totals.payableCents = **51770**，goodsCents=51770、discountCents=26000、shippingCents=0 全为整数，无浮点漂移。失效区：手工插入 productId:'p-9999' 行 → 渲染进 `[data-role="invalid-lines"]`「失效商品 1 件 / 清空失效商品 / 已下架 / 删除」，**区内无 checkbox**（不可勾选），.cart-line 仍为 3。移动端吸底结算栏 position:fixed; bottom:56px; h=62，文案「全选 / 已选 6 件 / 合计 ¥485.80 / 已优惠 ¥200.00 / 去结算(6)」 |
| **CR02-12** 订单分栏 + 个人中心 | **通过** | 6 栏：全部(2) 待付款 待发货 配送中(1) 已完成(1) 已取消；逐栏点击后 .order-card 计数 = {all:2,pending:0,paid:0,shipped:1,done:1,canceled:0}，与该栏角标**逐一相等**。UI 真实流转：在「配送中」卡片点「确认收货」→ 弹窗确认 → Toast「已确认收货」、stats 由 shipped:1,done:1 变 shipped:0,done:2、分栏文本实时变「已完成(2)」；刷新后 SO202405190002:done 持久。个人中心：`[data-role="tool-grid"]` 恰 4 项（收货信息/账号安全/客服与帮助/关于双休购物）、`[data-action="order-shortcut"]` 4 个、`[data-action="all-orders"]` 存在、非零角标挂在配送中/已完成 |
| **CR02-13** 三档无横向滚动 + 无控制台错误 | **通过** | 跑了 **21 个「断点×页面」组合**（360/390/1280 × category、category/cat-fresh、product/p-1013、search?q=耳机、cart、orders、profile，均已登录）：documentElement.scrollWidth - innerWidth ≤ 1、无 undefined/NaN/[object Object]/TODO/待补、每页恰 1 个 h1、无重复 id、label[for] 全部指向存在节点、**0 条控制台 error/exception**。另：390px 分类页**抽屉打开时**重复 id 仍为 []、label 全部有效（证明"一份 DOM 一套 id"成立，未踩 E3）。attack.mjs 组 13 另行遍历 14 条路由（登录/未登录各一遍）0 异常 |
| **CR02-14** 五套测试 | **通过** | validate **161/0**、qa-extra **107/0**、e2e-render **23 场景全过**、attack **81/81**、attack2 **30/30**，退出码全部 0。git diff 佐证**既有断言未被删改**：tools/validate.mjs 为 +732/-0，qa-extra/attack/attack2 未改，e2e-render.mjs 仅 +13/-2（删掉的两行是 cart-mobile/profile-mobile 场景定义，替换为**带登录态**的同名场景，非断言） |

**通过率：13 条通过 + 1 条部分通过（CR02-7）= 13/14 完全通过，14/14 无"不通过"。**

---

## 主代理疑点核实

### 疑点 1 —— 移动端 Tab 条被裁切？**判定：不成立（合规的可横向滚动容器），但附 1 条 P3**

我从图里看到的事实（.qa-i/crop-tabstrip.png，390px 原始像素 3 倍放大，取 y=1290–1360）：四个 Tab 依次为「商品详情 / 规格参数 / 售后服务 / 用户评价 (」，**第 4 个 Tab 的计数只露出左括号，数字被视口右缘切断**。

几何测量（同场景，cr02-extra 疑点 1a–1d）：

    tablist  scrollWidth = 403   clientWidth = 358   overflow-x = auto   flex-wrap = nowrap
    4 个 tab 文本            ["商品详情","规格参数","售后服务","用户评价(1,369)"]
    最后一个 tab 自身是否裁切  最后一个 tab 的 scrollWidth <= clientWidth  → 未被自身裁切
    页面整体横向溢出          documentElement.scrollWidth - innerWidth = 0px

**判定**：容器 scrollWidth(403) > clientWidth(358) 且 overflow-x:auto → 这是一个**可横向滚动的 Tab 条**（E §8 明确要求 tabs 可横向滚动），第 4 个 Tab 的计数**可以被滑出来**，页面整体也没有横向溢出。因此**不是"真的溢出/被裁"缺陷**；主代理看到的「用户评价 (」是"未滚动到末尾时的正常显示"。

**但**：容器**没有任何滚动可见性提示**（无右侧渐隐遮罩、无箭头、无半露的第 5 项），用户没有理由知道还能滑 → 记 **P3（QA-CR02-05）**。

### 疑点 2 —— 移动端「猜你喜欢」卡片信息行混乱？**判定：成立（真实缺陷，已定位根因）**

我从图里看到的事实（.qa-i/product-mobile.png 与 3 倍放大裁剪 .qa-i/crop-related-meta.png）：首张推荐卡底部依次出现「已售 142」「0」「596 条评」「价」这类**数字被拦腰拆断**的行。

几何 / 行盒证据（390px，cr02-extra 疑点 2b + .qa-i/focus.mjs F2）：

    card#0  w=173 h=443
      .product-card__price  149x50  行盒=["¥499.00","¥699.00","7.14 折"]     <- 折成 2 行
      .product-card__meta   149x66  行盒=["已售 1420","★ 4.8 分 · 596 条评价","主动降噪 · 长续航"] -> 折成 3 行
    card#1  w=173 h=443
      .product-card__meta   149x88  -> 折成 4 行
    文本原文："已售 1420★ 4.8 分 · 596 条评价主动降噪 · 长续航"

根因（CSS 溯源，非猜测）：

    src/styles/components.css:533    .product-card__meta { display:flex; justify-content:space-between;
                                                            gap:var(--space-2); min-width:0; }   <- 没有 flex-wrap
    src/styles/pages-catalog.css:212 .page--category .product-card__meta { flex-wrap: wrap; }     <- G 只补了分类页

    实测：分类页卡片  meta flexWrap = "wrap"   （1280px，列宽 166px，高 88px，各子项各占一行 -> 干净）
          详情页推荐卡 meta flexWrap = "nowrap"（390px，宽 149px + min-width:0 -> 子项被横向压缩，
                                               「已售 1420」被压成 "已售 142"+"0"，
                                               「★4.8 分 · 596 条评价」被压成 "…596 条评"+"价"）

**判定：成立，且是 G 的修复范围不完整**——把 flex-wrap: wrap 只写在 .page--category 作用域下，漏了 .page--product 的推荐位卡片。这同时违反 E 的 SR-5（"宽度不足时按 已售 → 评价 → 店铺 顺序依次隐藏，**禁止换行溢出**"）与 CT-5 的固定信息层级。→ **P2（QA-CR02-02）**

### 疑点 3 —— 分类页加购圆钮仍与价格/标签重叠？**判定：不成立（已修复，几何级证明）**

几何证明（1280px 分类页 12 张卡，遍历每张卡内**所有末级文本节点**求与圆钮的矩形相交）：

    疑点3a 全部分类页卡片的加购钮与任何文本节点零相交（几何证明）
           -> "12 张卡全部零相交"
    疑点3d 加购钮与价格行/信息行**容器盒**零相交（比只看文本节点更严格）
           -> "12 张卡的价格行/信息行容器与按钮均零相交"
    疑点3b 折扣标签未被裁切（scrollWidth <= clientWidth，「折」字完整） -> "18 张卡折扣标签均未裁切"
    疑点3c 卡片标签文本未被裁切                                     -> []

我从图里看到的事实（.qa-i/crop-cat-card5.png = 原图 x990–1220 / y640–770 的 3 倍放大）：第 5 张卡渲染为
「**6.27 折** / 周末鲜生 / 已售 2831 / ★ 4.9 分 · 1,189 条评价 / 周末特惠 · 冷链直发」，
**「折」字笔画完整、右缘无任何橙色像素**；加购圆钮已不在此区域，落在卡片右下独立操作位。

代码佐证：src/styles/pages-catalog.css:221-223 的注释与规则明确把 .page--category .product-card__add 从 right/bottom: 8px 悬浮位改为底部独立操作位。**E 的 CT-6（与 PD-4 同批 P0）确认修复。**

### 疑点 4 —— 1280×720 下筛选面板是否不可达 / 页脚被顶飞？**判定：不成立（可达），但记录 1 条 P3**

测量（.qa-i/focus.mjs F3，1280×720）：

    .catalog-side  position=sticky  top=80px  高度=1943px   文档坐标 top=269
    [data-role="filter-panel"]  高度=1597px   position=static  overflow-y=visible
    文档总高=2349px   视口高=720px   最大 scrollY=1629
    「重置」按钮完全进入视口的 scrollY = [1500, 1560, 1620]（共 3 个采样点 / 最大 1629）
    页脚：滚动到底后 rect={"x":0,"y":615,"w":1280,"h":105,"bottom":720} -> 完整可见，未被顶飞
    横向溢出 = 0px

我从图里看到的事实（.qa-i/probe-1280x720-category-top.png 与 probe-1280x720-category-scrolled.png）：720px 视口下左栏从「全部商品」一直排到「重置」，右栏工具条 / 网格 / 分页器 / 页脚都正常。

**判定**：面板**全部可达**（页面正常滚动即可，页脚也完整可见），**不成立**。

**但记录 P3（QA-CR02-06）**：侧栏矩形随滚动 **1:1 位移**（top = 269 − scrollY），说明这条 position:sticky **实际不生效**——因为侧栏本身就是该 flex 行里最高的元素，没有可"粘"的余量。后果是：高度 1943px 的长侧栏在 720px 视口下，**「重置」只有滚到 scrollY ≥ 1500（最大 1629）才完全可见**。功能可达，但"侧栏 sticky"是死代码，且长面板体验不佳。

---

## 缺陷清单

> 严重级口径：P0 阻断验收 / P1 功能性缺陷或数据损失 / P2 需求不满足或验收点不可举证 / P3 一致性与体验。
> 本清单只记录**我复现过**的问题，不含任何推测。

| ID | 严重级 | 标题 | 复现步骤 | 期望 | 实际 | 证据 | 定位(file:line) | 整改建议 |
|---|---|---|---|---|---|---|---|---|
| **QA-CR02-01** | **P1** | SCHEMA_VERSION 2→3 升级会把**非演示账号的注册用户整体清空**（数据丢失 + 孤儿数据） | 1) 在 localStorage 写入 sxg:users=[{id:'u-13911112222',phone:'13911112222',...}]、sxg:meta={"schemaVersion":2,...}、sxg:products（18 条旧结构）、sxg:cart:u-13911112222、sxg:orders:u-13911112222；2) 启动应用（bootstrap()） | 老用户保留，仅目录与演示账号按 v3 重建 | sxg:users 变成**只剩 2 个演示账号** [13800138000, 13900139000]；13911112222 **消失**；而 sxg:cart:u-13911112222 / sxg:orders:u-13911112222 **仍残留在存储里**（孤儿数据）。页面不白屏（这点没问题） | cr02-extra **B1**：「丢失！升级后 users=[13800138000,13900139000]，而 sxg:cart/orders 键仍残留 → 孤儿数据」；B2/B3 单独验证目录确实重建成功（meta 置 3、18 条带 shopName/skuGroups），说明**是账号被覆盖而不是没升级** | src/js/api/mock-api.js:892-910（writeDemoAccounts() -> writeUsers(users) **全量覆盖**）；:928-932（needSeed 由 meta.schemaVersion !== SCHEMA_VERSION 触发，CR-02 把常量从 2 提到 3，该路径**必然**命中） | 把 writeDemoAccounts() 改为 **merge**：只补齐缺失的演示账号，保留其他用户；或版本升级分支只 writeCatalog() + 对已存在的演示账号做字段补齐，**不要整体替换 users 数组**。另建议清理孤儿 sxg:cart: / sxg:orders: 键。 |
| **QA-CR02-02** | **P2** | 商品详情页「猜你喜欢」卡片信息行/价格行在 390px **按字符断行**（主代理疑点 2），违反 E 的 SR-5「禁止换行溢出」 | 390px 打开 #/product/p-1013 → 滚到「猜你喜欢」 | 卡片 meta 行按「已售 → 评价 → 店铺」依次隐藏或整体换行，**数字不被拆断** | .product-card__meta 因 flex-wrap:nowrap + min-width:0 被压缩，渲染成「已售 142 / 0 / 596 条评 / 价」；card#1 的 meta 折成 4 行（149×88） | 几何：meta 149×66（3 行）/ 149×88（4 行），price 149×50（2 行）；CSS 实测分类页 flexWrap=wrap、详情页 flexWrap=nowrap；截图 .qa-i/product-mobile.png、裁剪 .qa-i/crop-related-meta.png；cr02-extra 疑点 2b 失败明细 | 渲染：src/js/components/product-card.js（meta 行结构）；样式：src/styles/components.css:533（.product-card__meta 无 flex-wrap）＋ src/styles/pages-catalog.css:212（**只给 .page--category 补了 wrap**） | 在 pages-catalog.css 增加 .page--product .product-card__meta { flex-wrap: wrap; }（或对 .product-card--compact 统一加），并给子项加 white-space:nowrap 防止数字被拆；按 SR-5 在窄容器下依次隐藏评价/店铺。 |
| **QA-CR02-03** | **P2** | CR02-7 的「SKU 切换 → **库存**联动」在现有数据上**不可举证** | 在任意商品详情页切换规格，观察 [data-role="stock-hint"] | 切到不同 SKU 时库存件数变化 | 18 件商品**每一组** SKU 的库存都相同（p-1013 标准版 200 / 降噪版 200、p-1010 24 包 500 / 48 包 500…）；唯一有差异的 p-1014 是 曜石黑:90 / 月光白:0，而 0 库存项被 disabled 禁止选中 → 用户**永远看不到库存变化** | .qa-i/sku.mjs 的 18 行库存矩阵；cr02-extra **CR02-7c**：「库存 200 件 → 库存 200 件｜目录层：库存有差异的商品 1 件 / 库存相同 17 件 ["p-1014:90/0"]」 | src/js/api/mock-api.js 的 skuGroups 派生（每个 option 直接取商品 stock） | 让至少 1–2 件商品的第二个规格有不同库存（如 p-1010「48 包」=120 件、「24 包」=500 件），使 CR02-7 的库存联动可被真实验收；机制本身已通（数量夹取与 stock-hint 均随 SKU/商品变化）。 |
| **QA-CR02-04** | P3 | components/field.js 的 renderQtyStepper 已是**死代码**，但仍产出 .stepper 类名 | 全仓 grep renderQtyStepper | 旧实现删除或改指向 .qty-stepper | 12 个页面文件**无一**引用它，函数仍 return h('div',{class:'stepper stepper--md'})；一旦有人再次引用，PD-4 的 644×150 错位会**立刻复现** | cr02-extra **A7**；src/js/components/field.js:716-738、:757（default 导出仍带它） | src/js/components/field.js:716 | 删除 renderQtyStepper 与其 default 导出项（组件归 F），或让它内部转调 qty-stepper。 |
| **QA-CR02-05** | P3 | 390px 详情页 Tab 条**无任何滚动可见性提示** | 390px 打开 #/product/p-1013，看图 | 用户能看出「还能往右滑」 | 第 4 个 Tab 只露出「用户评价 (」，容器 overflow-x:auto 但无渐隐遮罩 / 箭头 / 半露项 | 几何 scrollWidth=403 > clientWidth=358；截图 .qa-i/crop-tabstrip.png（3 倍放大，可见计数被视口右缘切断）；cr02-extra 疑点 1a–1d 全通过（证明是**可滚动**而非裁切） | src/styles/components.css 的 .tabs--scroll 区块（组件归 F） | 给可滚动 Tab 条加右侧 mask-image 渐隐或 scroll-snap，让"还有内容"可见。 |
| **QA-CR02-06** | P3 | 1280×720 下分类页侧栏 1943px 高于视口，position:sticky **实际失效**，「重置」仅在页面最底部可见 | 1280×720 打开 #/category，从顶部滚到底 | 侧栏筛选面板在滚动中始终可操作 | 侧栏矩形随滚动 **1:1 位移**（top = 269 − scrollY，故 sticky 未生效）；重置完全进入视口只发生在 scrollY ∈ [1500,1620]（最大 1629）。功能可达、页脚未被顶飞、无横向溢出 | .qa-i/focus.mjs F3 输出；截图 .qa-i/probe-1280x720-category-top.png / -scrolled.png | src/styles/pages-catalog.css:550-557（.catalog-side { position: sticky; top: calc(var(--header-h-desktop) + var(--space-4)) }） | 若希望筛选面板常驻可操作：给 .catalog-side 加 max-height: calc(100vh - 96px); overflow-y: auto; overscroll-behavior: contain;，让内部滚动接管；否则删掉无效的 sticky 声明。 |

### 观察项（不单独计级，供主代理裁决）
| 编号 | 说明 |
|---|---|
| OB-1 | 订单快照里同一订单可含**两个店铺**的商品（订单卡显示「周末鲜生 等 2 家店铺」）。逻辑自洽，但"一个订单卡只挂一个店铺名"的表达在多店订单下信息量不足。 |
| OB-2 | 桌面端 #/cart 空车时右栏 .cart-summary 摘要卡不显示（responsive.css ≥1024 控制），此时「编辑」按钮仍显示在标题右侧且点击后会进入 is-editing（无行可编辑）。无功能损害，属"空态下的无效入口"。 |

---

## 对抗性测试记录

### 1) 我自建工具的第一版：21 条失败 → 只有 4 条是真缺陷（自我证伪记录）

我刻意把"上游的每句自述"翻译成**可能失败**的断言。第一版 cr02-extra.mjs 报 91 项 / 21 失败；逐条追查后 **17 条是我自己的断言写错**，只有 **4 条**是真缺陷。修正过程如下（这是"独立复现"必须付出的成本，也是我不采信自述的证据）：

| # | 我的错误 | 真实情况 | 修正 |
|---|---|---|---|
| 1 | import(path.join(ROOT,...)) 在 Windows 报 "Received protocol 'c:'" → A/B/F 三组整体异常 | 需要 file:// URL | 改用 pathToFileURL(...).href |
| 2 | 把 getProducts / addToCart / loginByPassword 当同步调用 | **全部 api 都是 async**（mock-api.js:983/1058/1098/1470/1583/1591/1750/1779） | 全部加 await（Node 侧与页面内都是） |
| 3 | Node 组断言始终"空转"（导入 storage.js 时 globalThis.localStorage 还是 undefined，全程内存模式） | 必须在**任何 import 之前**装好伪 localStorage 门面 | 顶层建 MemStorage 挂到 globalThis，每次用 resetStore() 清空同一实例 |
| 4 | 断言"清空筛选后恢复 18 件" | 分页生效后首页就是 **12** 件 | 改判 12 件（本身成为 CR02-4 的证据） |
| 5 | 面包屑 aria-current 读 [data-crumb]（li 元素） | aria-current="page" 在内层 span.breadcrumb__current | 改为后缀查询 |
| 6 | Tab 选择器写了 [role='tab'], [data-action='tab'], [data-tab] | 页面根节点带 **data-tab**（product-detail.js:435），文档序最先命中根节点 → 点了个寂寞 | 只用 [role='tab'] |
| 7 | 缺货 SKU 断言 tabindex === '-1' | 用的是原生 disabled，tabindex 为 null；实测 focus() 后 activeElement 不变（真不可聚焦） | 改为**实测可聚焦性** |
| 8 | totals.totalCents | 真实键名是 **payableCents / goodsCents / discountCents / shippingCents** | 改键名（并核对 payableCents === Σ 单价分×数量） |
| 9 | stats.completed | 真实键名是 **done**；ORDER_STATUS_LABEL = {pending,paid,shipped,done,canceled} | 改键名 |
| 10 | 订单角标选择器 .badge / .tab__badge | 计数由 tabs.js:65 渲染为 .tabs__count 文本 (n) | 从分栏文本正则取数 |
| 11 | 个人中心快捷入口选择器 [data-role='order-shortcuts'] | 真实钩子是 **[data-action="order-shortcut"]**（profile.js:131/244） | 改选择器 |
| 12 | 吸底栏"最后可见元素"取到 MAIN.page（它包含吸底栏） | 应排除吸底栏的**祖先** | 加 el.contains(bar) 排除 |
| 13 | "面板最后控件不可见" | 命中的是桌面端 hidden 的 filter-apply；且 panelBottomDoc 在滚动**之后**才算（多加了 scrollY） | 先算文档坐标，再看 overflow 是否截断 |
| 14 | "工具网格/订单页含假入口"失败 | 命中的是**注释里"我们不做某功能"的合规说明** | 静态检查前先剥离注释行 |
| 15 | 购物车登录后为空 | 同样是 async 未 await（session/cart 都没写进去） | 全部 await + 打印中间结果自证 |
| 16 | sxg:cart:{userId} 注入失效行失败 | 存储结构是**数组**不是 {lines:[]} | 按数组注入 |
| 17 | 商品详情 CR02-9 判"URL 未写 tab" | 实际**有写**（product-detail.js:446-448 的 replaceState）；首次误判源于第 6 条（点到了根节点） | 修正后 ?tab=reviews / ?tab=params 均正确 |

最终收敛为 **145 项 / 4 失败**，4 条失败**全部**是真实缺陷（A7、B1、CR02-7c、疑点 2b）——**零假阳性**。

### 2) 对抗性用例清单（cr02-extra.mjs 分组）
- **A 组 33 条（契约与静态）**：冻结文件未被改、越界改文件、.qty-stepper 的 inline-flex、死代码、index.html 顺序与外链、47 个模块 import 完整性、整数分、分页默认口径、分面自洽（24 个分面逐项回算）、排序单调、分页零交集、种子规模、SKU/评价/参数/分布形状、SCHEMA_VERSION、RUL-21 文案冻结、SORT_OPTIONS 值域、E-A1/A4/A8 的"不做假入口"。
- **B 组 16 条（存储/迁移/越权）**：v2→v3 迁移、非法 JSON 自愈、未登录越权（UNAUTHORIZED）、订单非法流转（ORDER_NOT_FOUND）、真实写回、整数分合计、全不选归零、账号隔离、无 window/document/localStorage 下的 Node 纯净性。
- **C 组（真实浏览器）**：CR02-1..13 全量交互，含"造无结果""翻到末页""缺货 SKU""手输 999 / abc""滚动到底比对遮挡"。
- **D 组（4 个疑点）**：像素 / 几何级判定。
- **E 组（XSS）**：搜索词注入 <img src=x onerror=...> 与 <script>；结果页 h1 原样显示为**文本**、页面无 img[src=x] 节点、window.__XSS 未置位；attack.mjs 另用**阳性对照**证明检测器有效（14.5）。
- **F 组（回归）**：CR-01 检索（耳机 3 条 / 耳击 2 条 relaxed / 乱码 0 条有兜底）、榜单接口、账号链路（错密码拒绝、未注册手机号拒绝、正确密码可登录、昵称校验）。

### 3) 我额外补的浏览器探针（上游没有覆盖的对抗角度）
| 探针 | 结论 |
|---|---|
| 满车购物车（3 店铺 6 件）桌面 + 移动真实截图 | 见 CR02-11 行；截图 probe-cart-1280-filled.png / probe-cart-390-filled.png |
| 失效商品注入 p-9999 | 落入 [data-role="invalid-lines"]，**区内无 checkbox**，.cart-line 计数不变 |
| 「编辑」按钮真实点击 | 文案「编辑」→「完成」，页面根 .is-editing 生效（**CA-5 已修复**） |
| 订单「确认收货」UI 全链路 | 分栏角标 1→0 / 1→2、Toast「已确认收货」、**刷新后持久**（A23 通过） |
| 移动端抽屉打开时的重复 id / label | dup=[]、label 全有效、h1=1（E3 的重复 id 风险**未发生**） |
| 移动端抽屉 0 命中 | apply 按钮变 disabled=true、文案「没有符合条件的商品」→ **不是死按钮**；抽屉可关闭、body 滚动恢复（A29 前置不可达，但**无死锁**） |
| 1023 → 1280 断点 | 抽屉自动关闭（data-state 置空）、mode 由 sheet 变 inline、position:static、body 滚动恢复、无横向溢出 → **A26 通过** |
| 一屏 1280×720 侧栏 sticky 扫描 | 见疑点 4 |

---

## 上游自述复核

| 上游 | 声称 | 我的判定 | 依据 |
|---|---|---|---|
| 主代理 | node tools/validate.mjs → 161 项 0 失败 | **属实** | 我独立复跑：「全部通过：161 项断言，0 失败」，EXITCODE=0 |
| 主代理 | node tools/qa-extra.mjs → 107 项 0 失败 | **属实** | 我独立复跑：「对抗性断言：107 项全部通过，0 失败」，EXITCODE=0 |
| **E** | D3/PD-4 根因是 .stepper 同名冲突，应换 .qty-stepper | **属实且已落地** | components.css:1039 .qty-stepper{display:inline-flex}；页面源码 A6 扫描无残留 .stepper；实测 138×46 px |
| **E** | CT-6 加购圆钮压住折扣 / 标签 | **属实（历史），现已修复** | 几何零相交 + 3 倍放大裁剪里「折」字完整 |
| **E** | EF-1 cart-mobile.png 与 profile-mobile.png 曾是同一张登录页 | **属实，主代理已修** | 本轮 cart-mobile.png(21361 B) 与 profile-mobile.png(44716 B) 已不同；e2e 场景加了 login，两者文本量分别为 82 / 222，h1 分别为「购物车」「个人中心」 |
| **E** | A14 应可断言数量控件 ≤200×≤56 | **可实现且通过** | 实测 138×46，display 与 flex-direction 均正确 |
| **F** | .qty-stepper 实测 138×46 px、inline-flex | **属实（逐字一致）** | 我的独立测量：138×46px display=inline-flex flex-direction=row |
| **F** | 分面命中数 = 实际筛选结果数 | **属实** | 24 个分面（17 品牌 + 4 价格 + 3 标签）逐项回算，0 处不一致 |
| **F** | getProducts({}) 不带分页仍返回全部 18 条 | **属实** | len=18、paginated=false；页面默认每页 12 条只在显式分页时生效 |
| **F** | E-A7：升级到 v3 的副作用"演示账号被还原" | **严重低估** | 真实副作用是**所有非演示账号被删除**（QA-CR02-01）；F 只登记了"演示账号被还原" |
| **F** | F-A1/F-A2：ratingScore / reviewCount 按规则实现（4.9 / 1369） | **属实** | 页面显示「4.9 分 · 1,369 条评价」，与派生规则一致 |
| **G** | 分类树 / 筛选 / 分页 / URL 同步已实现 | **属实** | CR02-1..5 全部通过，URL 可复制还原 |
| **G** | 详情页面包屑 / 图集 / SKU / 四 Tab / 猜你喜欢 / 移动吸底栏已实现 | **基本属实** | CR02-6/8/9/10 通过；CR02-7 **库存联动不可举证**（部分通过） |
| **G** | 已修复「数量步进器 644×150 错位」 | **属实** | 实测 138×46、三控件横排零重叠；分类页 / 详情页 / 购物车均无 .stepper |
| **G** | 已修复「卡片加购钮遮挡」 | **属实（分类页）** | 12 张卡文本 + 容器盒零相交；**但未覆盖详情页推荐卡的信息行换行**（QA-CR02-02，属另一个问题） |
| **H** | 购物车店铺分组 / 失效区 / 吸底结算栏已实现 | **属实** | 3 组、Σ 组内 = 总行数、失效区不可勾选、移动吸底栏 fixed bottom:56px |
| **H** | 订单 6 状态分栏 + 真实流转 | **属实** | 6 栏角标与卡片数逐一相等；确认收货真实写回且刷新持久 |
| **H** | 个人中心订单快捷入口 + 工具网格 | **属实** | 4 个 [data-action="order-shortcut"] + all-orders + 非零角标；tool-grid 恰 4 项 |
| **H** | 已修复「编辑」按钮死链 | **属实** | 点击后文案变「完成」、根节点带 .is-editing、吸底栏切换为「删除选中(n)」 |
| **H** | 已修复 .stepper--sm 错位 | **属实** | 购物车行内实测 class="qty-stepper qty-stepper--sm"，114×38 px |
| **H/E** | RUL-21：保留「配送中」、不做「待评价」 | **属实** | 剥离注释后扫描：订单页无「待收货」、个人中心无「待评价」/「我的收藏」/「优惠券」/「地址管理」/「浏览足迹」 |

---

## 未验证 / 无法验证项与残余风险

| # | 项 | 为什么没验 | 残余风险 |
|---|---|---|---|
| 1 | **E 的 A29**（"在移动端抽屉内造出无结果组合 → 关闭后仍显示空态"） | **前置条件在当前实现下不可达**：抽屉内命中 0 时 [data-action="filter-apply"] 被 disabled（文案「没有符合条件的商品」），无法把 0 命中组合写进 URL | 低。我用**更严格**的替代路径验证了同一目标：390px 直接打开 #/category?brands=声阔&price=0-5000 → 空态正常、按钮可用、无横向溢出、无脏文本；且抽屉可关闭、body 滚动恢复，**不存在死锁** |
| 2 | **A31 键盘全链路**（纯键盘走完 分类→筛选→排序→翻页→详情→切图→切 SKU→切 Tab→加购） | 我逐段验证了键盘可达性（图集 ←/→、Tabs ←/→/Home/End、SKU role=radio），但**没有**用真实 Input.dispatchKeyEvent 走完一整条 Tab 顺序链路 | 中低。focus ring 与 tabindex 由现有组件统一处理，attack.mjs 组 12 已覆盖触控目标 ≥44px；建议主代理在 CR-03 补一条真实键盘 e2e |
| 3 | **A13 中「Tab 键无法聚焦缺货 SKU」** | 我用的是 focus() 后检查 activeElement（原生 disabled 使其不可聚焦），未发送真实 Tab 键事件 | 极低（原生 disabled 语义确定） |
| 4 | **A30 全站售罄态**（把 stock 改成 0） | 未构造该数据状态 | 低。stock-hint 与数量夹取已验证随库存变化 |
| 5 | **A32 URL 跨标签复制还原** | 我在同一标签内做了「URL 直开还原」（?tab=reviews、?brands=&price=、?page=2 均正确还原），未新开标签 | 极低 |
| 6 | **e2e-render 的 cart-desktop 场景是空车** | 场景本身不入车，属场景设计而非缺陷 | 我已用自建探针补拍**满车**桌面 / 移动截图（probe-cart-1280-filled.png / probe-cart-390-filled.png） |
| 7 | **「删除选中」按钮的无障碍树** | 我一度从 innerText 误以为它在非编辑态可见；复测确认桌面端它 display:none（rect 0×0），**不进无障碍树** | 已排除，无风险 |
| 8 | **SCHEMA_VERSION 之后的 v3→v4 迁移** | 只验证了 2→3 | QA-CR02-01 修好后，建议把"升级不得丢非演示用户"写成 validate 的常驻断言 |

---

## 回归验证步骤

> 前置：cd C:/shuangxiugou/工程；起服务 $env:PORT='5199'; node server.mjs；全部命令用 node（不改执行策略）。

### 1) 五套既有测试（CR02-14 硬门槛，任何一条红了都不能交付）

    node tools/validate.mjs                                      # 期望：全部通过：161 项断言，0 失败（EXITCODE=0）
    node tools/qa-extra.mjs                                      # 期望：对抗性断言：107 项全部通过，0 失败（EXITCODE=0）
    node tools/e2e-render.mjs --port 5199 --cdp 9550 --out .qa-i # 期望：全部 23 个场景通过（EXITCODE=0）
    node tools/attack.mjs    --port 5199 --cdp 9461 --out .qa-i  # 期望：浏览器对抗检查 81 项全部通过（EXITCODE=0）
    node tools/attack2.mjs   --port 5199 --cdp 9462 --out .qa-i  # 期望：定向补测 30 项全部通过（EXITCODE=0）

### 2) 我新增的对抗性套件（本次交付物；修复后应变成 145/0）

    node tools/cr02-extra.mjs --port 5199 --cdp 9560 --out .qa-i
    # 当前实测：145 项，通过 141，失败 4（EXITCODE=1）
    # 修复 QA-CR02-01/02/03/04 后，期望 145 项全部通过（EXITCODE=0）
    # 只想跑静态组（不需要浏览器与服务）：node tools/cr02-extra.mjs --no-browser

### 3) 缺陷定向回归（每条一步操作 / 一条命令）
| 缺陷 | 定向回归 |
|---|---|
| QA-CR02-01 | node tools/cr02-extra.mjs --no-browser，看 **B1** 是否转绿；另手工：写入 v2 结构的 sxg:users（含一个非演示手机号）+ sxg:meta={schemaVersion:2} → 刷新 → 该手机号仍在 sxg:users 且可登录 |
| QA-CR02-02 | 390px 打开 #/product/p-1013 → 滚到「猜你喜欢」→ 读 .product-card__meta 的 getComputedStyle().flexWrap 应为 wrap，且**不再出现**「已售 142 / 0」「596 条评 / 价」这类断行（cr02-extra 疑点 2b 转绿） |
| QA-CR02-03 | 重跑 SKU 库存矩阵 → 至少 1 件商品的同组 SKU 库存不同且该项**可选**；详情页切换后 [data-role="stock-hint"] 变化（cr02-extra CR02-7c 转绿） |
| QA-CR02-04 | 全仓 renderQtyStepper 调用数 = 0 且函数已删除（cr02-extra A7 转绿） |
| QA-CR02-05 | 390px 详情页 Tab 条出现渐隐 / 箭头提示（人工看图 .qa-i/probe-tabstrip-390.png 同位置） |
| QA-CR02-06 | 1280×720 打开 #/category：.catalog-side 应有内部滚动，或滚动中「重置」可稳定可见（.qa-i/focus.mjs F3 的 resetFullyVisibleAtScrolls 覆盖范围显著大于 [1500,1620]） |

### 4) 防回归（建议加入 validate.mjs 的常驻断言）
1. **升级不丢账号**：构造 schemaVersion:2 + 1 个非演示用户 → bootstrap() → 断言该用户仍在 users 且 cart/orders 键无孤儿。
2. **卡片信息行不换行**：对 #/product/p-1013 的推荐卡断言 .product-card__meta 的 flexWrap === 'wrap' 且高度不超过允许行数 × line-height。
3. **SKU 库存可举证**：断言目录中至少存在 1 件商品的同组 SKU 库存不同，且两个选项均可选。

---

**报告结束。** 本报告不含任何未经复现的结论；所有数值均可用上述命令与 .qa-i/ 下的截图 / JSON 逐条回放。
