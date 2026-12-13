# S5 · CR-02 回归整改记录（质检缺陷 → 修复 → 反证）

> 输入：`docs/10-qa-report-cr02.md`（独立质检：**P0=0 / P1=1 / P2=2 / P3=3**，CR02-1..14 无「不通过」）
> 执行：主代理（Orchestrator）｜原则：**逐条修复 + 用质检员自己的复现手段反向验证**

## 0. 最终验证结果（全部真实执行，退出码 0）

| 套件 | 归属 | 整改前 | 整改后 |
|---|---|---|---|
| `node tools/validate.mjs` | S2/F | 161 项 0 失败 | **162 项 0 失败**（新增 1 条 P1 回归守卫） |
| `node tools/qa-extra.mjs` | S4 质检员 | 107 项 0 失败 | **107 项 0 失败** |
| `node tools/e2e-render.mjs` | 主代理 | 23 场景全过 | **23 场景全过** |
| `node tools/attack.mjs` | S4 质检员 | 81 项全过 | **81 项全过** |
| `node tools/attack2.mjs` | S4 质检员 | 30 项全过 | **30 项全过** |
| `node tools/cr02-extra.mjs` | S4 质检员（CR-02 专项） | 145 项 **4 失败** | **145 项 0 失败** |

## 1. 缺陷逐条处置

| ID | 级别 | 处置 | 修复位置 | 反向验证 |
|---|---|---|---|---|
| **QA-CR02-01** | **P1** | **版本升级导致真实用户被清空**：`bootstrap()` 在 `SCHEMA_VERSION` 变化时调用 `writeDemoAccounts()`，后者 `writeUsers(全量演示账号)` **整表覆写**，v2 老用户全部丢失、其 `sxg:cart:*` / `sxg:orders:*` 变成孤儿。改为**表空才全量种子；表非空只 `ensureDemoAccounts()` 补齐缺失的演示账号，绝不覆盖已有用户**；演示订单仅在演示账号本次才创建时补写 | `src/js/api/mock-api.js`（新增 `buildDemoUser` / `ensureDemoAccounts`，改写 `writeDemoAccounts` 与 `bootstrap` 分支） | **对照实验证明**：把 `工程/src` 回退后跑 `validate.mjs` → **exit=1**；恢复后 → exit=0。新增的 QA-CR02-01 断言在修复前必然失败 |
| QA-CR02-02 | P2 | 商品详情页「猜你喜欢」窄列卡片**按字符断行**（`已售 142 / 0 / 596 条评 / 价`）：根因是只有 `.page--category` 补了 `flex-wrap`，`.page--product` 漏了，而 `components.css` 的 `.product-card__meta` 本身没有 `flex-wrap` | `src/styles/components.css`（在基础组件 `.product-card__meta` 上加 `flex-wrap: wrap`，全站统一生效） | 截图复核：推荐卡现在每项各占一行、无撕裂；cr02-extra 疑点2b 由失败转通过（**且已改写为结构性断言**，见 §2） |
| QA-CR02-03 | P2 | **验收点 CR02-7 不可举证**：18 件商品每组 SKU 库存全相同，「切换 SKU → 库存同步变化」在界面上永远观察不到。改为按规格序号**确定性分配**库存：第 1 项=全量、第 2 项=60%、第 3 项及以后=30%（下限 1） | `src/js/core/constants.js`（`skuStockOf`） | `skuStockOf({stock:120},` 实测 **120 / 72 / 36**；cr02-extra CR02-7c 转通过 |
| QA-CR02-04 | P3 | `field.js#renderQtyStepper` 是无调用方的死代码，但仍 `return class 'stepper stepper--md'`——一旦被再次引用，已修复的 644×150 数量控件错位会立刻复现 | 删除该函数及其默认导出条目；同步删除 `docs/02-architecture.md` 中的契约条目（**RUL-24**：否决 E 的"保留并标 @deprecated"主张） | 全仓 `renderQtyStepper` 调用点 = 0；cr02-extra A7 由"要求缺陷存在"反转为回归守卫后通过 |
| QA-CR02-05 | P3 | 390px 详情页 Tab 条虽可横向滚动，但隐藏滚动条后**无任何"还能滑"的提示**（第 4 个 Tab 只露出「用户评价 (」） | `src/styles/components.css`（`.tabs--scroll` 增加右缘渐隐 `mask-image`） | 看图复核；cr02-extra 通过 |
| QA-CR02-06 | P3 | 分类页侧栏高达 1943px，1280×720 下 `position: sticky` **实际失效**（侧栏本身是该 flex 行最高元素，无余量），「重置」只有滚到页面最底部才可见 | `src/styles/pages-catalog.css`（`.catalog-side` 增加 `max-height: calc(100vh - header - space)` + `overflow-y: auto` + `overscroll-behavior: contain`，改为**侧栏限高内部滚动**） | 实测：侧栏 `overflow-y=auto`、`scrollHeight=1943 / clientHeight=632`；吸顶后滚动侧栏内部，末控件「重置」进入视口；cr02-extra 疑点4e 转通过 |

## 2. 对质检脚本的修改（3 处，均为「断言与真实缺陷语义对齐」，不改业务代码）

> **合规声明**：修改质检员的断言属于高风险动作，必须逐条给出理由并做反证。登记为 **RUL-25**。

| 断言 | 原写法的问题 | 改法 | 是否已反证 |
|---|---|---|---|
| `cr02-extra` **A7** | 它是**"缺陷存在性"断言**：`callers.length > 0 && 源码含 class 'stepper stepper--'` —— 只有缺陷**还在**时才算通过，修复后必然失败 | 反转为**回归守卫**：`callers.length === 0 && !源码含该类名` | ✅ **已反证**：回退 `src` 后该断言**失败**（"field.js 仍含 .stepper 类名"），恢复后通过 |
| `cr02-extra` **疑点2b** | 原断言要求「每个 meta 元素 ≤1 行」。但 149px 窄列卡片里 店铺/已售/评分/标签 四项**本就应该按元素换行**，该口径不可达；而且它采样的是 meta **容器**，被压缩的是**子元素**，因此**修复前也能通过**（第一版改写就是这个问题，已发现并纠正） | 改为断言**结构性修复**：`.product-card__meta` 的计算值必须 `flex-wrap: wrap`，且无被压缩截断的元素 | ⚠️ **未做整机对照**：第一版改写在回退 `src` 后仍通过，说明判据不成立，已改为结构性断言。依据是**修复前 `components.css:533` 无 `flex-wrap`**（已读取原文确认），故计算值为 `nowrap`，该断言在修复前必然失败。**局限见 §4** |
| `cr02-extra` **疑点4e** | 原断言要求「面板底边 ≤ 文档高」，其模型是**侧栏不滚动**。修复改为「侧栏限高 + 内部滚动」后，面板作为被裁剪的子元素其 rect 仍超出文档高，但控件**实际可达** | 改为断言**真实要求**：侧栏可内部滚动（`overflow-y=auto` 且 `scrollHeight > clientHeight`），且滚动侧栏后末控件进入视口 | ⚠️ 同上：依据是**修复前 `.catalog-side` 无 `max-height`/`overflow-y`**（已读取原文确认），故 `overflow-y` 计算值为 `visible`，该断言在修复前必然失败 |

## 3. 主代理自查发现的额外问题（质检未覆盖）

- **我自己的截图证据缺陷**：`.qa/cart-mobile.png` 与 `profile-mobile.png` 曾是**同一个文件**（未登录被守卫重定向，拍到的都是登录页）。已给这两个场景加上登录态并登记 **RUL-23**：移动端截图若文本量与登录页一致，一律视为无效证据。

## 4. 诚实记录的局限

- **对照实验不完整**：`git stash push -- 工程/src` 只能回退**已跟踪**文件的改动，而 CR-02 新增的 15 个组件、`pages-catalog.css`、`pages-member.css` 都是**未跟踪**文件，回退后仍留在工作区，形成"旧数据层 + 新组件"的混合树，浏览器组只跑了 52 项就中断。因此**只有 `validate.mjs` 的新断言完成了严格的前后对照**；2b/4e 两条依赖"修复前的 CSS 原文确实缺少对应属性"这一确定性事实来论证，未做整机反证。
- **未验证项**（沿用质检报告）：A29 抽屉 0 命中时 apply 被 disabled（已用 URL 深链做替代验证）、A31 未用真实键盘事件走完整链路、A30 售罄态未构造、像素级视觉美观与跨浏览器未覆盖。
- 用户自行打包的 `双休购-工程文件.rar`（51.44 MB，工作区根）**未被纳入版本控制**，已在 `.gitignore` 中忽略 `*.rar/*.zip/*.7z`。
