# 定期购

面向「工作日没时间采购、把采购压缩到周末」的都市人群的购物网页应用；
本分支（**定期购**）在原有商城之上增加了**定期采购任务**与**条件触发自动采购**，让采购有计划的成分。

**零依赖原生 Web 栈**：HTML5 + CSS3 + ES2020 ES Modules —— 无构建步骤、无 npm 运行时依赖、无 CDN，克隆下来即可运行。

> **第一版核心功能（CR-01）**：主页为**搜索引擎模式**的简单主页 —— 用户输入文字，在前端商品数据库中检索**最接近**的商品并返回结果；
> 首页下方为**最近高频搜索榜**与**最近高频成交榜**（各支持**日榜 / 周榜**）。见 `docs/05-change-requests.md`。

> **本分支新增（CR-03 · 定期购）**：
> 1. **定期采购任务**：每周 / 每月 / 每隔 N 天 / 指定日期，按商品 + 规格 + 数量自动采购；
> 2. **判定条件**：到手价、库存（含到货提醒）、评分、评价数、距上次采购天数、距计划日天数，支持「全部满足 / 任一满足」；
> 3. **触发动作**：每个任务自选「自动下单」或「生成待确认采购单」，并受**单次预算上限**与**自动下单上限**约束（超限自动降级为待确认）；
> 4. **计划性**：采购日历（当月计划点 / 已执行 / 已错过）、本月计划笔数与预计支出、执行记录；
> 5. **时间推进模拟器**：计划时钟与真实时间解耦，一键推进一天 / 一周 / 一月，并**逐周期补跑**，让条件真的被触发。
>
> 设计与冻结契约见 **`docs/09-plan-design.md`**；专项断言套件 **`node tools/plan-check.mjs`**（36 项，含「阈值闸门 假 → 真」的完整证据链）。
> 原「双休购」的首页、分类、搜索、商品详情、购物车、订单、账号体系与双端响应式全部保留，界面基本不变。

---

## 1. 启动（三种方式，任选其一）

### 方式 A · 单文件 exe（**免安装 Node.js**，推荐给最终用户）

双击 **`..\交付\定期购.exe`** 即可（从工作区根看是 `产品\定期购\交付\定期购.exe`；**27.2 MB，2026-10-10 构建并通过全部验证**）。**单文件、免安装、免源码**：
前端资源全部内嵌在 exe 内（64 个内嵌资源），把它单独复制到任何目录（甚至 U 盘）都能运行，不需要 `src/`、`index.html`、`server.mjs`。

exe 自带**日历图标**与**完整版本资源**：右键 →「属性」→「详细信息」可见产品名 `定期购`、文件版本 `1.1.0`、
公司名 `定期购项目组`、版权与中文说明（版本号与 `src/js/core/constants.js` 单一来源，见 `tools/make-version.mjs`）。

```powershell
..\交付\定期购.exe                  # 默认 5173，自动打开浏览器
..\交付\定期购.exe --port 8080      # 自定义端口
..\交付\定期购.exe --no-open        # 不自动打开浏览器（适合脚本/自动化）
```

> **体积与启动开销（实测，同一台机器）**
>
> | 配置 | 体积 | 首次就绪 |
> |---|---|---|
> | 未压缩（仅图标 + 版本资源） | 89.3 MB | ≈ 0.17 s |
> | **UPX 压缩（默认）** | **27.2 MB（−70%）** | ≈ 0.38–0.55 s |
>
> 压缩的代价是启动时先自解压（多花约 0.2–0.4 秒），以及**部分杀毒软件对压缩壳敏感**（UPX 是常见误报来源）。
> 两项都可按需取舍：`node tools/build-exe.mjs --no-compress` 产出未压缩版。
> 压缩对 SEA 产物在 Windows 上实测可用（`verify-exe` 28 项 + 32 个浏览器场景均在压缩态下通过）。

### 方式 B · 双击一键启动（需要本机已装 Node.js）

双击项目根目录的 **`启动定期购.bat`** —— 它会自动切到脚本所在目录、自动定位 Node.js、
启动服务，并在**服务就绪后自动打开浏览器**（不会出现"打开时服务还没起来"）。
若端口已被占用则直接为你打开页面，不会报错。停止服务：在窗口里按 `Ctrl + C`。

### 交付文件夹「定期购」的组成

`交付/` 是**只含运行所需文件**的交付文件夹，由脚本一键组装，不含任何编程过程产物
（无 `docs/` 设计文档、无 `tools/` 构建与测试脚本、无测试套件、无版本库）：

| 内容 | 用途 |
|---|---|
| `定期购.exe` | 单文件程序，免安装 Node.js（推荐），27.2 MB |
| `启动定期购.bat` + `server.mjs` | 备选启动方式（需本机 Node.js） |
| `index.html` + `src/`（62 个文件） | 网页源码，供 `.bat` 模式使用（exe 不需要） |
| `使用说明.txt` | 面向使用者的中文说明（唯一非运行依赖文件，可删） |

**一键组装与构建**：

```powershell
node tools/make-dist.mjs           # 只组装核心文件（不动已构建的 exe）
node tools/build-exe.mjs           # 组装 + 图标/版本 + SEA 注入 + UPX 压缩 + 自动验证（一条命令全搞定）
node tools/build-exe.mjs --no-compress   # 同上，但不压缩（89.3 MB，启动更快、杀软误报更少）
node tools/build-exe.mjs --out dist      # 产物只写到 dist/，不动交付夹
node tools/make-icon.mjs           # 只重新生成图标（零依赖手写 PNG/ICO 编码器）
node tools/make-version.mjs        # 只重新生成版本事实（version.json + version-info.rc）
node tools/verify-exe.mjs          # exe 等价性 + 图标 + 版本资源验证（28 项）
node tools/check-runtime.mjs       # 校验文件夹内每个文件都是运行链路需要的
node tools/plan-check.mjs          # CR-03 定期购专项断言（38 项）
```

> **构建前必看（两个 Windows 坑，脚本已自动处理，但值得知道）**
> 1. 交付夹里的程序**正在运行**时，Windows 会锁住它所在的目录：脚本会改用「逐项覆盖 + exe 文件级改名让位」，
>    正在运行的实例不受影响，新版本写到原路径（下次启动即生效）。
> 2. `rcedit` 写图标/版本资源时**不能传含中文的路径参数**（会报 `Failed to commit changes`）：
>    脚本先把宿主复制到 `.build/work/app.exe`（纯 ASCII）写资源，再拷回目标路径。
> 3. 写资源必须发生在 **postject 注入之前**——postject 之后资源节不能动，否则 SEA blob/fuse 会被破坏。

> `check-runtime.mjs` 从 `index.html` 出发做依赖可达性分析，能证明交付文件夹
> **「不多一个文件、不少一个文件」**：多出无引用的文件会报 [多余]，被引用却缺失会报 [缺失]。

> **exe 的注意事项**
> 1. 体积约 **89 MB** —— 内嵌了完整的 Node.js 运行时（这是"单文件免安装"的代价）。
> 2. **未做代码签名**，首次运行 Windows SmartScreen 可能提示"已保护你的电脑"：点「更多信息」→「仍要运行」即可。
>    （原因：SEA 是把 blob 注入官方 node.exe，会使其原有数字签名失效，postject 也会提示 "signature seems corrupted"。）
> 3. 个别杀毒软件可能对"被修改过的 node.exe"误报，属已知的 SEA 打包副作用，可加信任。
> 4. 运行时会保留一个控制台窗口用于显示端口与日志，**关闭该窗口即停止服务**。

### 方式 C · 命令行启动（开发用）

```powershell
# 工作目录：C:\shuangxiugou
node server.mjs                 # → http://127.0.0.1:5173

# 自定义端口
$env:PORT=8080; node server.mjs
```

打开 <http://127.0.0.1:5173/> 即可使用。hash 路由 + 深链接回退，任何页面都能直接刷新或复制 URL 到新标签页。

**用手机体验**：手机与电脑连同一局域网时，用手机浏览器访问 `http://<电脑局域网IP>:5173/` 即可看到移动端布局（底部 TabBar）。
同一套代码、同一个 URL，**靠 CSS 媒体查询自适应**，不是两套页面。

## 2. 测试与自检

```powershell
node tools/validate.mjs        # 零依赖纯逻辑断言套件（核心逻辑的确定性证据）
node tools/qa-extra.mjs        # 对抗性与边界断言套件
```

**真实浏览器端到端验证**（需要本机已安装 Chrome 或 Edge）：

```powershell
$env:PORT='5199'
$srv = Start-Process -FilePath node -ArgumentList 'server.mjs' -WorkingDirectory 'C:\shuangxiugou' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2
node tools/e2e-render.mjs --port 5199 --out .qa
Stop-Process -Id $srv.Id -Force
```

它会用无头 Chrome 真实渲染 15 个场景（360 / 390 / 1280 宽，含**真实登录后**的页面），断言：应用已渲染、**无横向溢出**、
无脏文本、无控制台异常、移动端有底部固定导航而桌面端没有、首页搜索框为视觉中心、顶栏未被竖向撑破；
并在浏览器里直接调用应用自身的搜索/榜单 API 做**功能级断言**。产物：`.qa/e2e-report.json`、`.qa/outline-<场景>.txt`（元素坐标尺寸文本）、`.qa/*.png`。

### 断言覆盖范围

- **账号链路**：手机号 / 验证码 / 昵称 / 密码 / 邮箱 / 密码提醒（含边界与错误分支）；验证码 **60s 节流 / 5 分钟过期 / 5 次错误作废**；
  密码强度三档与连续错误锁定；redirect 回跳白名单；用户状态机（注册 → 首登引导 → 密码登录 → 锁定 → 重置 → 注销）
- **CR-01 检索**：归一化 / 分词 / 打分表 / 排序稳定性 / 高亮区间；「耳机」召回、错别字「耳击」容错、乱码空结果兜底
- **CR-01 榜单**：滚动窗口（日 = 近 24h、周 = 近 7 天）、名次与并列规则、**日榜 ≠ 周榜**、榜单由事件聚合而非硬编码
- **金额**：整数「分」运算（`formatCents` / `sumCents` / `calcCartTotals`），杜绝浮点误差
- **健壮性**：localStorage 不可用或被写入非法 JSON 时自动降级，不抛异常

## 3. 演示账号（首次运行自动写入 localStorage）

| 手机号 | 密码 | 资料状态 | 用途 |
|---|---|---|---|
| **13800138000** | **Sxg12345** | 已完成（昵称「周末买手小林」、邮箱 `xiaoman@example.com`、密码提醒已设置、含 2 条示例订单） | 密码登录、改密、找回、购物车、订单、双榜 |
| **13900139000** | **Sxg12345** | 未完成（无昵称/邮箱/密码提醒） | 验证「首登强制引导」与路由守卫拦截 |

> **验证码为开发模式**：点击「获取验证码」后，页面会直接提示当前 6 位验证码，方便完整体验注册与验证码登录链路。

### 建议体验路径

1. **搜索引擎式主页**：打开 `#/` → 在视觉中心的搜索框输入「耳机」→ 查看结果页（命中高亮、匹配度、命中字段、排序切换）
2. **容错检索**：输入错别字「耳击」→ 仍能召回耳机类商品（相似度兜底）；输入「zzzzqqqq」→ 空态 + 相近商品兜底（**不会白屏**）
3. **榜单**：回到首页 → 切换「日榜 / 周榜」→ 两个榜单内容不同；多搜几次后回首页，高频搜索榜计数会变化（证明是事件聚合）
4. **注册与首登**：`#/register` 用任意未注册手机号注册（开发模式会提示验证码）→ **强制进入四步引导**：昵称 → 密码 → 邮箱 → 密码提醒
5. **后续登录**：`#/login` 支持「验证码登录 / 密码登录」双 Tab；用上面新建的账号 + 密码登录
6. **忘记密码**：`#/forgot` 三步（手机号 → 验证码 → 新密码）→ 成功后展示**该账号的密码提醒**
7. **账号安全**：`#/settings/security` 改昵称、改密码（需旧密码）、换绑邮箱、改密码提醒、退出登录、注销账号
8. **双端布局**：把浏览器窗口从 1280px 拖到 390px 宽 —— 底部 TabBar 出现、双榜从左右两列变为上下堆叠，全程无横向滚动条

## 4. 目录结构

> 本文件位于**工程根 `工程\`** 内，下列路径均相对该目录。
> 交付文件夹 `..\交付\` 由 `node tools/make-dist.mjs` 从本目录复制生成。

```
工程\
├─ index.html                 # 唯一入口：语义化骨架 + #app + 首屏占位 + 常驻 toast/modal 容器
├─ server.mjs                 # 零依赖静态服务器（端口 5173，PORT 可覆盖；含 MIME、SPA 回退、路径穿越防护）
├─ 启动定期购.bat            # 一键启动（GBK+CRLF 编码，双击即用）
├─ README.md
├─ docs\
│  ├─ 00-master-workflow.md   # 主工作流 / 技术栈裁决 / 需求矩阵 R1–R17 / 变更单索引 / 裁决记录 RUL-01..14
│  ├─ 01-product-design.md    # 产品设计（路由、字段字典、文案、断点、设计令牌的唯一口径）
│  ├─ 01b-cr01-search-design.md  # CR-01 增量设计（搜索打分公式、榜单窗口口径、种子数据规格）
│  ├─ 02-architecture.md      # 架构与模块契约、路由表、localStorage schema
│  ├─ 03-implementation-notes.md # 实现说明、需求矩阵自测、手动测试脚本、已知限制
│  ├─ 04-qa-report.md         # 独立质检报告（缺陷清单与证据）
│  └─ 05-change-requests.md   # 变更单（CR-01：搜索引擎模式 + 搜索/成交双榜）
├─ src\
│  ├─ styles\  tokens｜base｜layout｜components｜pages｜responsive
│  └─ js\
│     ├─ main.js              # 引导：种子化 → 恢复会话 → 挂载导航壳 → 启动路由 → 错误兜底
│     ├─ router.js            # hash 路由：path 参数 + query、守卫链、回跳白名单、标题与滚动复位
│     ├─ store.js             # 极简状态容器：会话 / 购物车 / UI + 局部重渲染 + 跨标签页同步
│     ├─ core\                # ★纯 ESM，可被 node 直接 import
│     │  ├─ constants.js  validators.js  security.js  domain.js  money.js  dom.js
│     │  ├─ search.js         # CR-01：归一化 / 分词 / 打分 / 排序 / 高亮
│     │  └─ ranking.js        # CR-01：事件聚合 / 日周窗口 / Top-N 榜单
│     ├─ api\   storage.js（localStorage 封装 + 内存降级）｜mock-api.js（假后端 + 自动种子化 + 事件注入）
│     ├─ components\  header｜tabbar｜toast｜modal｜field｜product-card
│     └─ pages\  home（搜索引擎式）｜search｜login｜register｜onboarding｜forgot-password｜
│                category｜product-detail｜cart｜orders｜profile｜settings-security｜not-found
└─ tools\  validate.mjs｜qa-extra.mjs｜e2e-render.mjs｜attack.mjs｜attack2.mjs
          make-dist.mjs（组装交付文件夹）｜build-exe.mjs（打包 exe）｜verify-exe.mjs｜check-runtime.mjs
```

## 5. 技术栈与约定

- **无构建**：源码即产物，浏览器直接运行 ES Modules；所有 `import` 均带 `.js` 扩展名。
- **纯逻辑层**：`src/js/core/*` 与 `src/js/api/*` 顶层不访问 `window` / `document` / `localStorage`，可被 Node 直接 import 断言。
- **金额**：一律整数「分」（`*Cents`），仅渲染层用 `formatCents()` 格式化为 `¥1,299.00`。
- **路由**：hash 路由，同时支持 path 参数（`#/product/:id`）与 hash query（`tab/step/status/q/sort/redirect/phone`）。
  `#/` 为搜索引擎式首页，`#/search?q=&sort=&page=` 为结果页（**均无需登录**，加购才要求登录）。
- **检索**：归一化 → 中文 2-gram + 词典分词 → 多字段召回（name/brand/category/tags/keywords/description）→
  打分（完全相等 100 / name 包含 90 / keywords 包含 80 / 品牌分类 60 / 分词覆盖 40–75 / 相似度兜底 50–70 / 描述 30）
  → 排序（匹配分 → 销量 → 成交热度 → 价格 → id，**全序且确定**）→ `<mark>` 高亮。
- **榜单**：由 `sxg:events:search` / `sxg:events:deal` 事件**实时聚合**派生，非硬编码；窗口为滚动 `(now−24h, now]`（日）与 `(now−168h, now]`（周）。
- **数据**：`localStorage` 假后端（键前缀 `sxg:`），模拟 200–600ms 网络延迟；不可用或被写入非法 JSON 时自动降级为内存并 `console.warn`。
- **响应式**：同一 URL、同一 DOM，仅靠 `min-width` 媒体查询切换（480 / 768 / 1024 / 1280）；`<1024px` 底部 TabBar，`≥1024px` 顶部导航。
- **可访问性**：`<label for>` 关联、错误 `aria-live="polite"`、`:focus-visible` 焦点环、触控目标 ≥44px、Modal 焦点陷阱 + Esc、跳过导航链接。

## 6. 已知边界

1. **无真实后端**：数据保存在本机浏览器（localStorage），换浏览器或清缓存即回到种子状态；密码仅做演示级哈希，**不具备真实安全性**。
2. **无支付**：结算仅生成演示订单，页面明确提示「演示环境不接入支付」；不提供退款与取消订单链路。
3. **无短信通道**：验证码由前端生成并以开发模式提示条展示，仅用于演示完整校验链路。
4. **未做的模块**（按产品口径不出现入口）：收藏、评价、优惠券中心、地址簿管理、手机号变更。
5. **存储降级**：隐私模式 / 配额已满 / 数据损坏时数据只在内存中，刷新后回到种子状态（页面功能不受影响）。
6. **短查询噪声**：为提高错别字召回率，长度 ≤2 的查询采用更宽松的相似度阈值（RUL-10），代价是单字共用词可能带来少量噪声召回
   （例如搜「耳机」可能额外召回「有机小番茄」）。这是**有意的召回优先**取舍。
7. **服务器回退策略**：无扩展名的未知路径回退 `index.html`；带静态资源扩展名（`.js/.css/.json/.svg/.png` 等）且文件不存在时返回 404，避免把 HTML 当作模块返回。
8. **验证范围**：自动化验证基于无头 Chrome（Chromium 152）；Tab 键顺序、颜色对比度、屏幕阅读器与跨浏览器（Firefox / Safari）为**人工验证项**，未纳入自动化。

## 7. 许可证（License）

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，完整条款见 [LICENSE](./LICENSE)。SPDX：`LicenseRef-MITNC-1.0`。

简要说明（以 `LICENSE` 原文为准）：

- 对除 **Excluded Party** 外的任何人，授予 MIT 式的使用、复制、修改、合并、发布、再分发、再许可与销售权利；
- **Excluded Party** 包括 Anthropic, PBC 及其关联方、代表其行事的员工/承包商/代理人，以及其运营的爬虫、训练/评测管线、模型、产品与内部研究模型（如 Claude、Claude Code、ClaudeBot 等）；
- 对 Excluded Party 不授予任何权利，并保留文本与数据挖掘权利；任何向其再许可或明知提供本作品的转授权均无效；
- 本作品按 **AS IS** 提供，不附任何明示或默示担保。

> 说明：MITNC-1.0 是 **source-available（源代码可用）** 的自定义许可证，并非 OSI 认证的开源许可证；GitHub 可能将其标注为 `Other`。第三方依赖、字体、图标等如带有单独许可证，仍以其各自许可证为准。
