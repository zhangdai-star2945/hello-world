# 双休购物 · 独立代码质检报告（S4 / D · QA Reviewer）

> 文档编号：04｜工作区：C:\shuangxiugou｜作者：S4 独立代码质检员（立场：怀疑，只采信可复现证据）
> 上游：docs/00-master-workflow.md（R1–R14 + R11′/R15/R16/R17 + RUL-01..14）、docs/05-change-requests.md（CR-01 + CR01-1..9）、
> docs/01b-cr01-search-design.md（搜索打分与榜单窗口最终口径）、docs/01-product-design.md、docs/02-architecture.md、docs/03-implementation-notes.md
> 本报告全部结论均来自本人真实执行的命令与真实输出；未采信任何上游自述。**未修改任何业务代码**（git status 工作区干净，唯一新增为 tools/qa-extra.mjs 与 .qa-qa/ 下的测试与证据文件）。

---

## 交接摘要（给主代理）

1. **结论：有条件交付。** 主流程（注册 → 首登强制引导 → 检索与双榜 → 加购 → 结算 → 订单 → 账号安全 → 注销）在真实 Chrome 中全部跑通；上游 3 条自测结论与 4 个自述修复经独立复验**全部成立**。
2. **阻断级缺陷：0 个 P0。** 未发现服务起不来、注册登录不通、守卫可绕过、开放重定向可利用、XSS 可注入、金额浮点误差等问题。
3. **P1 缺陷 1 个：QA-01** —— 收货信息存在**全局键 sxg:receiver**：账号 A 保存的收货人姓名/手机号/地址，账号 B 登录后在「个人中心 → 收货信息」能直接看到，且**注销账号后仍残留**。属跨账号 PII 泄露，建议本轮必修。
4. **P2 缺陷 4 个**：QA-02 移动端顶栏没有任何「登录/头像」入口（与 CR-01 §三「移动端同构」冲突，01 §2.4 的「动作位」空缺）；QA-03 重复 id（顶栏搜索与页面搜索的 err-searchKeyword、登录页双 Tab 的 err-phone）；QA-04 sxg:users 被外部写坏后演示账号不再重建（RUL-08 无自愈）；QA-05 结算表单不回填已保存收货信息且硬编码预填演示账号手机号 13800138000。
5. **P3 建议 9 个**：注销后残留 sxg:code:*（含明文验证码）、榜单窗口键盘左右键只在「日榜」按钮生效、normalizeChars 对 emoji 不保长（与 01b §5.2 冲突）、分类页与详情页缺周末主题载体（01b A4 未落实）、验证码登录无「记住我」开关、404 页请求地址恒空、折扣文案注释与实现不一致、结果页排序按钮宽度小于 44px、静态服务器暴露 .git/ 与 tools/ 等非交付文件。
6. **需求矩阵通过率：24 / 26 条完全通过（92.3%），2 条部分通过（R10 注销残留、R13 重复 id 与触控目标），0 条不通过。** CR01-1..9 九条验收点**逐条通过**。
7. **主代理定向补测（覆盖空白 1/2/3）结论：全部通过。** 首登引导第 3/4 步真实填写邮箱与密码提醒（含密保问题+答案分支）后完善度 **4 / 4**、邮箱脱敏展示、非法输入全部内联拦截；忘记密码三步 UI 链路完整（错误码延后到第 3 步校验并回跳第 2 步、未设置提醒有独立分支文案、重置后新密码可登录旧密码被拒）；账号安全页六项入口均存在且 Modal 可用（Esc 可关）。证据见 §5 与 §7。
8. **最需立刻修的 3 件事**：① QA-01 把收货信息改为按 userId 存储（键 sxg:receiver:<userId>）并纳入注销清理；② QA-02 移动端顶栏补「登录/注册」与「头像▾」；③ QA-03 为搜索错误节点与登录双 Tab 的错误节点生成唯一 id。
9. 上游产物（01/01b/02/03）与实际代码存在 6 处不一致，见 §10；其中 03 号文档「已知限制」里的「忘记密码未做真机验证」「引导只验证了跳过」两条**现已由本人补齐覆盖并通过**。
10. 未做像素级与视觉美观验证（本会话模型无图像输入能力），也未验证 Tab 顺序、对比度实测、屏幕阅读器、跨浏览器；残余风险见 §8。

---

## 1. 质检范围与方法（实际执行的命令清单与环境）

**环境**
- OS：Windows｜工作区：C:\shuangxiugou｜零依赖原生栈（无 npm 运行时依赖、无构建）
- 浏览器：Google Chrome 152.0.7977.83（headless=new，CDP 直连，端口 9460–9469）
- 静态服务：node server.mjs，PORT=5199（区别于默认 5173，避免与开发服务冲突；收尾已结束进程）

**实际执行的命令（全部真跑）**

    # 1) 上游自测复现
    node tools/validate.mjs                                        → 116 项断言 0 失败，退出码 0
    node tools/e2e-render.mjs --port 5199 --cdp 9460 --out .qa-qa   → 15/15 场景通过，退出码 0
    # 2) 本人新增的对抗性断言套件（零依赖，可独立运行）
    node tools/qa-extra.mjs                                        → 107 项断言，1 项失败（H2，对应 QA-08）
    # 3) 本人自建的浏览器对抗脚本（真实 Chrome + CDP，只读证据）
    node .qa-qa/attack.mjs  --port 5199 --cdp 9461 --out .qa-qa     → 81 项检查，6 项失败（QA-01..05）
    node .qa-qa/attack2.mjs --port 5199 --cdp 9462 --out .qa-qa     → 30 项定向补测，2 项失败（与 QA-02 同因）
    node .qa-qa/probe-c.mjs / probe-d.mjs / probe-e.mjs / probe-f.mjs / probe-g.mjs / probe-h.mjs / probe-i.mjs
    node .qa-qa/probe-traversal.mjs                                 → 原始未规范化路径的穿越测试
    # 4) HTTP 逐模块校验（46 条路径）
    $env:PORT='5199'; node server.mjs（后台）→ Invoke-WebRequest 逐条核对状态码与 Content-Type
    # 5) 静态审查
    全仓 grep（TODO/FIXME/待补/敬请期待/lorem/console.log/innerHTML/CDN/非相对 import）

**证据文件**：.qa-qa/attack-report.json、.qa-qa/attack2-report.json、.qa-qa/e2e-report.json、.qa-qa/outline-*.txt、.qa-qa/attack-log.txt、.qa-qa/attack2-log.txt；上游证据完好保留在 .qa/（未被覆盖）。

**未采信的替代验证手段**：本会话模型**不具备图像输入能力**，因此**没有把「看截图」当作任何结论的依据**；布局结论一律来自 .qa-qa/outline-*.txt 的坐标/尺寸文本与 DOM 实测（getBoundingClientRect / getComputedStyle）。

---

## 2. HTTP 与模块健康（R14）

| 检查 | 实测结果 |
|---|---|
| 页面模块 13 个 + core/api 10 个 + 组件 6 个 + 入口 3 个 = **32 个 JS** | 全部 200，Content-Type 全为 **text/javascript; charset=utf-8** |
| 6 个 CSS（tokens/base/layout/components/pages/responsive） | 全部 200，Content-Type 全为 **text/css; charset=utf-8** |
| index.html（/ 与显式路径） | 200，text/html; charset=utf-8 |
| 未知页面路径 /nonexistent-page | 200 且回退 index.html（响应体含 id="app"，深链接可用） |
| 不存在的静态资源 /src/js/pages/does-not-exist.js | **404**（不回退 HTML，避免 MIME 混淆） |
| 目录请求 /src/js/ | 404（不做目录列表） |
| 路径穿越 /../../Windows/win.ini、/..%5c..%5cWindows/win.ini | 200 但返回 index.html（**未读到根目录之外的文件，穿越防护有效**） |
| 非 GET/HEAD 方法 | server.mjs:110 返回 405 |
| PORT 覆盖 | PORT=5199 生效并响应 200 |
| 缓存头 | 全部响应带 Cache-Control: no-store |

**加固建议（QA-14，P3）**：web 根即项目根，因此 /.git/config、/.git/HEAD、/server.mjs、/tools/validate.mjs、/docs/*.md、/.gitignore 均可被读取（已实测 200 与内容片段）。本机 127.0.0.1 场景危害有限，但 server.mjs:170 会打印局域网地址，建议对以点开头的路径段与 /tools、/docs 返回 404，或把 web 根收窄到交付目录。

---

## 3. 需求矩阵核验表

> 结论口径：**通过** = 本人有可复现的自动化或真机证据；**部分通过** = 主体成立但存在已登记缺陷；**不通过** = 未满足；**无法验证** = 环境或能力所限（须说明原因）。

### 3.1 R1–R14 + R11′/R15/R16/R17

| ID | 需求 | 结论 | 证据 | 备注 |
|---|---|---|---|---|
| R1 | 手机号注册 | **通过** | probe-i：10 位号码 → 内联「手机号格式不正确，请输入 11 位大陆手机号」；已注册号码 → 内联「该手机号已注册，请直接登录」且「去登录」入口可见（hidden=false）；未勾选协议时提交按钮 disabled=true、勾选后 false；提交后 hash=#/onboarding?step=1 且 sxg:users 出现 13700003333。qa-extra J1/J2/J3、D1/D2 | 注册会话按 01 §5.5 写入 sessionStorage（remember=false），故 localStorage 无 sxg:session 属预期 |
| R2 | 首次为验证码登录 | **通过** | attack 4.1–4.7：发送后展示开发模式码与「59s 后重发」；**刷新页面后倒计时由 59s 连续到 56s**（基于 sentAt，不重置不卡死）；5 次错误逐次提示「还可尝试 4/3/2/1 次」，第 5 次「验证码已失效，请重新获取」，此后正确码亦被拒；60s 内重发提示「操作过于频繁，请 50s 后再试」；把 expiresAt 改为过去后提交 → 「验证码已过期，请重新获取」。qa-extra F1–F7（含每日上限 10 次） | 开发模式提示见 constants.js:13（MOCK_DEV_MODE=true） |
| R3 | 首登引导完善资料 | **通过** | attack 2.x/2.y：资料未完成的 13900139000 登录后直链 #/、#/cart、#/profile、#/orders、#/settings/security、#/search、#/product/:id、#/category 全部被拉回 #/onboarding?step=1；同文档内连续手改 hash 亦然。attack 10.1–10.4 四步 + 唯一性冲突 + 强度条 medium + 跳过 + 完成页；attack2 A1–A11 真实填写邮箱与提醒语 | 「强制」的口径 = 昵称 + 密码（domain.js:53 isProfileCompleted）；邮箱与提醒为可跳过项，完成后仍可由个人中心「去完善」回到 #/onboarding?step=3/4（profile.js:139） |
| R4 | 昵称 2–16、唯一性 | **通过** | attack 10.1：「该昵称已被使用，换一个试试」且不进入下一步；qa-extra D4（1 字/17 字/emoji/全空格/纯下划线全部拒绝，16 字与中文合法）、J5（改回自己当前昵称不冲突） | — |
| R5 | 密码 8–20 含大小写+数字、强度条、二次确认、改密需旧密码 | **通过** | qa-extra D5/D6（7 位/21 位/无大写/无数字/弱口令 Password1 全部拒绝；8 位与 20 位合法；weak/medium/strong 分级）；attack 5.1/5.2（连续 5 次错误密码 → 「密码错误次数过多，请 15 分钟后再试」，锁定期内**正确密码同样被拒**）；qa-extra G1（15 分钟锁定 + 解锁后计数清零）；qa-extra J6（旧密码错误 → OLD_PASSWORD_WRONG；新旧相同 → PASSWORD_SAME_AS_OLD） | — |
| R6 | 邮箱格式 / 换绑 / 脱敏 | **通过** | attack2 A3（a@b → 内联「邮箱格式不正确，例如 name@example.com」）；A4（真实落库 sxg:users.email）；A9/A10（个人中心与账号安全均显示 q***@example.com 与 139****9000，完整邮箱不出现在页面文本）；D2 换绑 Modal 含新邮箱 + 短信验证码 + 获取验证码（提示发到 138****8000）；qa-extra D7/D8/J9 | — |
| R7 | 密码提醒二选一 | **通过** | attack2 A5–A8：提醒语 9 字与 51 字被内联拦截（「提醒语需 10–50 个字符」），合法文本真实落库 passwordHint{type:text}；B1–B3：选密保问题后问题区展开，落库 {type:question, question:你母亲的姓名是？, answer:mypet2024}（答案转小写）；qa-extra D9/D10 | — |
| R8 | 后续登录（双通道 / 记住我 / 错误次数与锁定） | **通过** | attack 5.x（密码通道锁定链路）；qa-extra J12（锁定期间正确密码经 API 亦被拒）；RUL-03 双 Tab 单文件（login.js）；attack 4.x 验证码通道 | 缺陷 QA-10（P3）：验证码 Tab 无「记住我」开关，login.js:413 硬编码 remember:true |
| R9 | 忘记密码三步 + 展示该账号密码提醒 | **通过** | attack2 C1–C7（UI 全链路）：第 1 步 → 第 2 步自动发码；第 2 步仅校验格式（错误码 000000 仍进入第 3 步）；第 3 步提交时校验验证码 → 错误码被拒**并回跳第 2 步**（attempts 0→1，密码未被改）；改正确码后可再次进入第 3 步；非法新密码在**本地拦截且验证码仍为 active**（未消耗）；成功后展示「我常用的是生日加名字首字母」；C6 新密码可登录、旧密码 PASSWORD_WRONG；C7 未设置提醒的账号显示「该账号还没有设置密码提醒 / 登录后可在「个人中心 → 账号安全」中补充」，卡片 state=empty | attack 6.1–6.3 独立复现同一结论 |
| R10 | 个人中心 / 账号安全 | **部分通过** | attack2 D1：改昵称/改密码/换绑邮箱/改密码提醒/退出登录/注销账号六项在 #/settings/security 均可见；D2：四个 Modal 均可打开（表单控件 1/3/2/5 个）且 **Esc 可关闭**；D3：改昵称真实提交后落库且 Modal 关闭；qa-extra J10/J11（users/cart/orders/session 清空、同号码可再注册） | **扣分项**：QA-01（注销后残留收货人姓名/手机号/地址，且为全局键 → 跨账号可见）、QA-06（残留 sxg:code:register:<phone>，含明文验证码）、QA-05（结算不回填已保存收货信息） |
| R11 | 双休购物业务 | **通过** | attack 7.1/7.2（购物车整数分：¥0.10+¥0.20=¥0.30、10×¥0.01=¥0.10）；probe-f 3/4（无订单账号订单页空态可见 + 去逛逛按钮；演示账号 2 张订单卡含配送中/已完成状态标签、合计与优惠、再次购买）；probe-g（分类页 18 件商品、四项排序；详情页加购与立即购买；未登录点加购被守卫） | 备注：R11 的「周末特惠（周六/周日主题 + 限时倒计时）」按 CR-01 已从首页移除，01b A4 要求改由分类页/详情页承载，实际仅存在于个人中心「我的周末」卡（probe-g 实测 theme=周末下单日、countdown=03:07:32，分类页无该区块）→ QA-09（P3） |
| R11′ | 主页 = 搜索引擎模式 | **通过** | probe-i/probe-h：DOM 中 banner、carousel、countdown、category-shortcut、weekend-deals、delivery-promise、recommend-grid 命中数 **0**；#view 内搜索表单之上只有 H1.home-brand 一行；首屏媒体块（≥64px）0 个；首屏可点击元素 390px=20、360px=17（01b S6 要求 ≤20）；搜索框 360px 实测 326×50px 居中；e2e outline：品牌语 → 搜索框 → 热门词 → 历史词 → 双榜 | 01b S4 要求宽度 = 视口 − 32px，实测 326（360−34，左右各 17px），差 2px，不构成破版 |
| R12 | 双端兼容 | **通过** | attack 12.x：360/390/768/1024/1280 五档 overflow 全为 0px；小于 1024 时底部 TabBar 存在且桌面导航隐藏，大于等于 1024 时反之（1024 与 1280 实测 tabbar=false、headerNav=true、双榜 2 列）；e2e 15 场景 overflow=0px | 768px 临界点实测：tabbar=true、headerNav=false、rankCols=1、搜索框 558px、无溢出，未塌陷 |
| R13 | 可访问性 | **部分通过** | attack 15.1（登录页输入全部有 label 关联）；attack2 D2（Modal Esc 关闭 + 焦点陷阱，modal.js:167-205）；index.html 含 skip-link、lang="zh-CN"、viewport；qa-extra K4（[hidden] 兜底 display:none!important） | **扣分项**：QA-03 重复 id（桌面首页 err-searchKeyword 2 个、登录页 err-phone 2 个 → aria-describedby 指向首个节点）；QA-13 结果页排序按钮宽度 26–36px（高 44px）；对比度、Tab 顺序、屏幕阅读器未验证（见 §8） |
| R14 | 可运行 / 可验证 | **通过** | node tools/validate.mjs → 「全部通过：116 项断言，0 失败」退出码 0；node tools/e2e-render.mjs → 「✓ 全部 15 个场景通过」退出码 0；HTTP 46 条路径核对（见 §2）；README.md 第 16/19/30/40 行给出启动与测试命令；未知路径回退 index.html 实测 | — |
| R15 | 文本模糊检索 | **通过** | attack 8.1–8.5：耳机 → 3 条命中（p-1013、p-1014 匹配度 100%，p-1003 50%），带 mark.hl 高亮与「命中：商品名 / 关键词」；耳击 → p-1013/p-1014 均 50%；zzzzqqqq → 0 命中但「本周热销」6 条兜底；无 q 时进入「输入关键词开始搜索」引导态；同词两次检索顺序完全一致；qa-extra H1/H3–H10 | QA-08（P3）：normalizeChars 对 emoji 不保长 |
| R16 | 双榜（日/周，Top10 + 前三徽标） | **通过** | attack 9.1（日榜搜索榜与成交榜各 10 条、1/2/3 徽标存在）；9.2（切周榜后内容与日榜不同且非空：周榜 p-1013 居首 vs 日榜 p-1015 居首）；9.3（点榜单条目 → #/product/p-1013，商品 ID 一致）；qa-extra I1（(now−24h, now] 左开右闭）、I2/I3（日榜 p-1015=12 次、周榜 p-1013=20 次；成交日榜 p-1010=18 件、周榜 p-1004=26 件）、I7（空事件兜底非空） | 榜单为滚动窗口，跨零点不清零（RUL-12） |
| R17 | 搜索与成交事件可统计 | **通过** | attack 8.6（切换排序前后事件数 186→186）、8.7（page=2 返回 recorded=false 且事件数不变）、8.8（3 秒内同词第二次 recorded=false）、8.9（搜「水杯」后回首页，p-1015 搜索榜计数 15 次→16 次）；qa-extra I4（新增 3 条事件后 metric+3）、J10（下单写成交事件）；页面与种子中无写死的名次数组 | 落库条件与 RUL-14 完全一致（mock-api.js:1711-1722） |

### 3.2 CR-01 验收点（CR01-1..9）

| ID | 结论 | 证据 |
|---|---|---|
| CR01-1 | **通过** | probe-i：禁止区块命中 0；首屏媒体块 0；首屏可点击 20/17（≤20）；搜索框为 #view 内第一个 form 且其上只有品牌语一行；brandLine=「双休购物 · 搜你想买的」 |
| CR01-2 | **通过** | attack 8.1：前两条为 p-1013、p-1014（匹配度 100%），按匹配度降序，信息条「找到 3 件商品 · 用时 2.2ms」 |
| CR01-3 | **通过** | attack 8.2 + qa-extra H4：耳击 → p-1013/p-1014（50%）；levenshtein(耳击,耳机)=1、windowSimilarity=0.5（RUL-10 阈值 0.5 生效） |
| CR01-4 | **通过** | attack 8.3：zzzzqqqq → 卡片 0、空态可见、文案「没有找到「zzzzqqqq」相关的商品」、「本周热销」6 条、整页可见文本 360 字符（不空白） |
| CR01-5 | **通过** | attack 9.1/9.2 + qa-extra I2/I3：日/周榜内容不同且均非空，前三名有金银铜徽标 |
| CR01-6 | **通过** | attack 9.3：点击榜单首条 → hash=#/product/p-1013，h1=「无线蓝牙耳机 半入耳式」，与条目 data-product-id 一致 |
| CR01-7 | **通过** | attack 8.9：一次真实检索后回首页，对应商品搜索榜计数 15→16（事件聚合而非硬编码）；qa-extra I4 同结论 |
| CR01-8 | **通过** | attack 12.x（360/1280 overflow=0，双榜 360 单列、1280 双列）+ e2e narrow-360、home-desktop（搜索框 638px、centeredOffset=0） |
| CR01-9 | **通过** | probe-g：未登录可正常浏览首页（20 条榜单条目）与搜索结果页（3 张卡）；点加购 → toast「请先登录」+ hash=#/login?redirect=%23%2Fsearch%3Fq%3D…（详情页则 redirect=%2Fproduct%2Fp-1010）；「立即购买」同样被守卫 |

---

## 4. 缺陷清单

> 严重级：P0 阻断 / P1 严重 / P2 一般 / P3 建议。所有缺陷均只记录，未修改业务代码。

| ID | 严重级 | 标题 | 复现步骤 | 期望 | 实际 | 证据 | 定位 | 整改建议 |
|---|---|---|---|---|---|---|---|---|
| QA-01 | **P1** | 收货信息为全局键，跨账号可见且注销后残留 | ① 用 A 账号（13800138000）结算或保存收货信息；② 退出后注册并登录 B 账号；③ 打开 #/profile → 收货信息；④ 或注销 A 后直接读 localStorage | 收货信息按账号隔离；注销后随账号一并清除 | B 账号能看到 A 的姓名/手机号/地址；A 注销后 sxg:receiver 仍保留「林小满 / 13800138000 / 上海市浦东新区张江路 88 号 3 号楼 502」 | attack 11.2 失败输出；probe-f 实测 stored 仍为全局键；profile.js:145 读取全局 getReceiver | mock-api.js:1489-1496（getReceiver/saveReceiver 用全局键）、constants.js:99、mock-api.js:1319-1322（deleteAccount 未清理） | 改为 storageKey.receiver(userId) 并在 deleteAccount 中 remove；收货信息弹窗按当前 userId 读取 |
| QA-02 | P2 | 移动端顶栏没有「登录 / 头像」入口 | 390px 宽打开 #/（未登录或已登录）→ 观察顶栏 | CR-01 §三 顶栏为「双休购物 [头像/登录]」且移动端同构；01 §2.4 移动端标题栏含动作位 | 顶栏仅返回箭头 + 标题；header-actions 子节点数 0；可见 to-login 0 个、account-menu 0 个 | attack 1.6 与 attack2 E1/E2 失败：barTags 为 BUTTON.app-header__back / P.app-header__title / DIV.app-header__actions，actionsChildren=0 | header.js:30-46（mobileBar 的 actions 容器未填充）、main.js:54-78（renderShell 未传移动端动作节点） | 在移动端顶栏注入登录/注册按钮与头像下拉（可复用 header.js:80-110 的 account 节点） |
| QA-03 | P2 | 同一页面存在重复 id，aria-describedby 指向错误节点 | ① 1280px 打开 #/（或 #/search、#/category）统计 #err-searchKeyword；② 打开 #/login?tab=code 统计 #err-phone | 每个 id 全文档唯一 | 桌面首页/结果页/分类页 err-searchKeyword 出现 2 次（顶栏搜索 + 页面搜索）；登录页 err-phone 出现 2 次（两个 Tab 各一份） | attack 15.2/15.3 失败：重复 id=["err-searchKeyword"]，#err-searchKeyword 数量=2；probe-e：登录页 dup=["err-phone"] | field.js:203-208（id 固定拼为 err-加 name）、field.js:355-364（搜索错误节点硬编码 err-searchKeyword）、login.js:83-95 与 136-155（两个同名 phone 字段） | 用渲染时生成的唯一实例 id（已有 nextId 机制）替换固定 id，并同步修正 aria-describedby |
| QA-04 | P2 | sxg:users 被写坏后演示账号不再重建（RUL-08 无自愈） | ① 打开 #/；② localStorage.setItem('sxg:users','{ broken json')；③ 刷新；④ 用 13800138000 / Sxg12345 登录 | 存储层容错后应能恢复演示账号（首次运行自动写入的承诺在任何时候可重建） | 页面不崩溃（容错生效），但 users 为空且不会重建，登录返回 PHONE_NOT_REGISTERED，演示链路直到手工 localStorage.clear() 才恢复 | attack 16.1 通过（不崩溃）；attack 16.2 失败：登录结果 ok=false、code=PHONE_NOT_REGISTERED | mock-api.js:865-887（needSeed 只看 meta.schemaVersion 与目录；usersMissing 仅在 needSeed 为真时才重建） | needSeed 判定追加「users 为空或缺少演示账号 id」，使演示账号可自愈（不影响真实用户数据） |
| QA-05 | P2 | 结算表单不回填已保存收货信息，且硬编码演示账号手机号 | ① 用任意账号保存收货信息；② 再加入商品 → #/cart → 结算 | 预填上次保存的收货人/手机号/地址 | 始终预填常量「林小满 / 13800138000 / 上海市浦东新区张江路 88 号 3 号楼 502」，已保存的「张三丰 / 13712345678 / 北京市朝阳区建国路 1 号院 2 号楼 1801」被忽略；对非演示账号而言预填的是别人的手机号 | probe-f：modal 预填 name=林小满、phone=13800138000，而 localStorage 的 sxg:receiver 为张三丰 | cart.js:168（const receiver 直接取 DEFAULT_RECEIVER）、constants.js:313-317 | 结算前 await api.getReceiver()，有则预填、无则用演示默认值（或改用当前用户手机号） |
| QA-06 | P3 | 注销后残留验证码状态键（含明文验证码） | 注册 13700008888 → 注销 → 检查 localStorage | 该号码相关键全部清除 | 残留 sxg:code:register:13700008888，内容含 code 与 status=used | attack 11.3 失败输出 | mock-api.js:1308-1324（deleteAccount 只清 cart/orders/lock/session） | deleteAccount 中一并 remove 该 phone 的四个 scene 前缀键 |
| QA-07 | P3 | 榜单日/周窗口的键盘左右键只在「日榜」按钮上生效 | ① #/ 首页点击「周榜」；② 聚焦「周榜」按钮按左或右方向键 | 01b §7.6.2：两个窗口按钮间可用左右键切换并立即生效 | 停留在周榜（不切换）；而在「日榜」按钮上按右方向键却能切到周榜，说明监听只挂在首个按钮 | probe-f：afterArrowRightOnDayBtn=week、afterClickWeek=week、afterArrowLeftOnWeekBtn=week | home.js:316-331（qs('[data-action=rank-window]', block) 只取到第一个按钮） | keydown 绑到 .rank-switch 容器做事件委托，或遍历两个按钮分别绑定 |
| QA-08 | P3 | normalizeChars 对代理对字符不保长，与 01b §5.2 冲突 | node tools/qa-extra.mjs（H2 断言） | 返回与输入长度严格相等的字符串（01b §5.2），高亮下标即原文下标 | normalizeChars('😀a').length=2 而原文 3；'🍒车厘子' 为 4 而原文 5（emoji 被折叠为 1 个空格） | qa-extra H2 失败：'🍒车厘子' 归一化后长度 4 不等于 5 | search.js:85-95（for...of 按码点迭代后只追加 1 个字符） | 按 UTF-16 码元迭代，或在代理对处补足 2 个空格；当前商品标题无 emoji，未造成可见错位 |
| QA-09 | P3 | 分类页与详情页缺「周末主题 + 倒计时」载体（01b A4 未落实） | 打开 #/category 与 #/product/p-1010 查找周末主题区块；再打开 #/profile | 01b A4：双休主题与倒计时载体改为「分类页顶部与商品详情页周末特惠区」 | 分类页与详情页均无该区块（hasCountdown=false）；主题实际只出现在个人中心「我的周末」卡 | probe-g：分类页 hasCountdown=false；profile 页 theme=周末下单日、countdown=03:07:32 | category.js（无 weekendTheme 引用）、product-detail.js（无 deal 区块）、profile.js:76-84 | 二选一：补实现到分类页与详情页（对齐 01b A4），或在 01b/03 中登记载体变更 |
| QA-10 | P3 | 验证码登录通道无「记住我」开关且硬编码 30 天会话 | 打开 #/login → 验证码 Tab | 01 §5.5：记住我默认勾选，勾选为 30 天 localStorage、不勾选为 2 小时 sessionStorage | 验证码 Tab 无该复选框，login.js 固定 remember:true，用户无法选择短会话 | login.js:413（loginByCode 传 remember:true）；复选框仅存在于密码面板（login.js:156-166） | login.js:156-166 与 413 | 把记住我提到 Tab 之外共用，或在验证码通道也渲染复选框 |
| QA-11 | P3 | 404 页「请求的地址」恒为空 | 访问 #/definitely-not-a-route | 展示被请求的原始 hash，便于定位 | 该段落始终为空（router 不向页面传 from） | not-found.js:19 读取 params.query.from；router.js:209-217 的 pageParams.query 只含 hash query | router.js:209-217、not-found.js:19 | router 在 pageParams 增加 from=parsed.hash，或页面改用 router.current.hash |
| QA-12 | P3 | 折扣文案注释与实现不一致 | 调用 discountRateText(15800, 9900) | 注释举例「15800 → 9900 得 6.3 折」 | 实算返回 6.27 折 | qa-extra E8 断言 | money.js:91 注释与 92-98 实现 | 统一口径（6.27 折更精确，建议改注释） |
| QA-13 | P3 | 结果页排序按钮宽度小于 44px | 390px 打开 #/search?q=耳机 → 量测排序条按钮 | 触控目标 ≥44px（01 §7.1 / R13） | 综合/价格↑/价格↓/销量 高 44px、宽仅 26–36px；skip-link 高 38px（42 个可交互元素中 5 个小于 44px） | attack 12.6 观测：综合 h44 w26、价格 ↑ h44 w36、价格 ↓ h44 w36、销量 h44 w26、跳到主要内容 h38 w116 | pages.css 的 .sortbar__item 内边距 | 排序按钮补 min-width:44px 或加大水平内边距；skip-link 补 min-height:44px |
| QA-14 | P3 | 静态服务器暴露 .git/ 与 tools/、docs/、server.mjs | 原始请求 GET /.git/config、/.git/HEAD、/server.mjs、/tools/validate.mjs | 只暴露交付所需的前端资源 | 均返回 200 与真实内容（.git/config 130 字节、server.mjs 5652 字节、validate.mjs 69687 字节） | probe-traversal.mjs 原始（未规范化）请求输出；越界请求 /../../Windows/win.ini 正确回退 index.html（穿越防护有效） | server.mjs:93-106（resolveSafePath 只做越界校验，无隐藏文件/路径白名单过滤） | 对以点开头的路径段与 /tools、/docs、/server.mjs 返回 404，或把 web 根收窄到交付目录 |

**缺陷统计：P0 = 0，P1 = 1，P2 = 4，P3 = 9，合计 14。**

---

## 5. 对抗性测试记录（输入 → 实际行为 → 判定）

### 5.1 XSS 专项（含阳性对照）

| 输入 | 注入位置 | 实际行为 | 判定 |
|---|---|---|---|
| img 标签带 onerror（写入 window 标记） | 昵称（onboarding / updateProfile） | 被 validateNickname 拒绝（nicknameAccepted=false），未落库 | 安全 |
| img 标签带 onerror | 密码提醒语（10–50 字任意字符，可落库） | 个人中心与账号安全页 img 元素数 0，window 标记未定义；文本只在文本节点渲染 | 安全（已转义） |
| img 标签带 onerror | 搜索词（#/search?q=…） | 结果页 h1 原样显示为文本「<img src=x onerror=window.__xssQuery=1>」，img 数 0，未执行 | 安全 |
| script 标签写入 window 标记 | 搜索词 | 无内联 script 节点产生，未执行 | 安全 |
| 阳性对照：把同一载荷直接 innerHTML 注入页面 | 页面内 | window.__xssControl=true（600ms 内触发） | 检测器有效，证明上表「未执行」结论可信 |
| 全仓 innerHTML 扫描 | 源码 | 仅 3 处：router.js:222（清空 view）、dom.js:33（h 的 html 选项）、pages/search.js:27 与 field.js:430 明确注释禁止 innerHTML 拼接用户输入；实际无调用方传入用户数据 | 安全 |

### 5.2 开放重定向（RUL-07，真实密码登录 + 真实回跳）

| redirect 取值 | 实际回跳 | 判定 |
|---|---|---|
| //evil.com | #/ | 通过（回退首页） |
| https://evil.com | #/ | 通过 |
| javascript:alert(1) | #/ | 通过 |
| /login | #/ | 通过 |
| /register | #/ | 通过 |
| /onboarding | #/ | 通过 |
| /profile | #/profile | 通过（合法回跳） |
| 另外 15 组：反斜杠变体、data:、vbscript:、带制表符的伪协议、前导空白、超长（大于 200）、空串、null、/login/../profile | 全部回退 #/ | 通过（qa-extra B1–B15） |
| /LOGIN（大小写变体） | isSafeRedirect=true → 跳到 #/LOGIN → 命中未知路由渲染 404 页（未进登录页、无开放重定向、无守卫绕过） | 观察项：按 RUL-07 字面口径应拒绝，建议黑名单比较转小写（已在 §10 登记） |

### 5.3 守卫绕过（RUL-06）与权限

| 场景 | 实际行为 | 判定 |
|---|---|---|
| 13900139000（资料未完成）登录后直链 #/、#/cart、#/profile、#/orders、#/settings/security、#/search、#/product/p-1010、#/category | 全部重定向到 #/onboarding?step=1（h1=完善资料，stepper 存在） | 通过 |
| 同文档内连续 location.hash 手改（最贴近地址栏手改） | 全部被拉回 #/onboarding | 通过 |
| 资料未完成访问未知路由 #/nonexistent-page | 渲染 404 页（未知路由判定优先于 RUL-06；notFound 属 RUL-06 豁免项） | 观察项：无越权风险，仅守卫优先级顺序差异 |
| 匿名访问 #/cart、#/profile、#/orders、#/settings/security | 重定向 #/login?redirect=%2Fcart 等（编码后的原路径） | 通过 |
| 匿名访问 #/、#/search、#/product/:id、#/category | 正常渲染 | 通过 |
| 未登录点加购 / 立即购买（搜索结果页、详情页） | toast「请先登录」+ #/login?redirect=原路径 | 通过（CR01-9） |

### 5.4 边界值（qa-extra D1–D11，共 40 余条断言，全部按预期）

- 手机号：1300000000（10 位）、130000000000（12 位）、12000000000、含字母 → 全部拒绝；+86 138-0013-8000 → 过滤为 86138001380。
- 验证码：12345（5 位）、1234567（7 位）、含字母 → 拒绝；012345 合法；输入 12a34567 → 过滤为 123456。
- 昵称：1 字、17 字、emoji、全空格、纯下划线 → 拒绝；16 字与中文合法。
- 密码：7 位、21 位、无大写、无数字、Password1（弱口令） → 拒绝；8 位与 20 位合法。
- 邮箱：a@b、a@@b.com、a..b@qq.com、a@-b.com、a@b-.com、65 位 → 拒绝；a@b.com 与 xiaoman@example.com 合法；脱敏输出 x***@example.com。
- 提醒语：9 字、51 字、纯数字 → 拒绝；密保答案 emoji → 拒绝；注销确认词必须是「注销」。

### 5.5 存储对抗

| 场景 | 实际行为 | 判定 |
|---|---|---|
| 塞入非法 JSON（sxg:users 为残缺 JSON，Node 侧伪造 localStorage） | 返回兜底值、清理该键、degraded=true、抛错 0 次 | 通过（qa-extra A1–A3） |
| 写出配额失败（setItem 抛 QuotaExceededError） | set 返回 false，键降级为内存并仍能读回 | 通过（A4） |
| 结构非法（sxg:products 存成字符串） | 由调用方 Array.isArray 兜底，不崩溃 | 通过（A3） |
| 浏览器内塞入非法 JSON 并刷新 | 页面完整渲染（可见文本 815 字符、h1 正常），无控制台异常 | 通过（attack 16.1） |
| 删除单个键 sxg:products 并刷新 | 自动重建 18 条商品目录，首页榜单可用 | 通过（attack 16.3） |
| localStorage 完全不可用（getter 抛 SecurityError） | 自动降级内存模式，页面完整渲染，控制台 0 异常 | 通过（attack 16.4） |
| 注销账号后的键残留 | users/cart/orders/session 已清；sxg:receiver 与 sxg:code:register:手机号 残留 | **不通过 → QA-01 / QA-06** |

### 5.6 金额浮点

| 输入 | 实际 | 判定 |
|---|---|---|
| 购物车两行 ¥0.10 + ¥0.20 | 应付合计 ¥0.30（行小计 ¥0.10 / ¥0.20） | 通过（无 0.30000000000000004） |
| 10 行 ¥0.01 | ¥0.10 | 通过 |
| sumCents(¥0.07×3) | ¥0.21 | 通过 |
| formatCents(123456789) 与 formatCents(-12345) | ¥1,234,567.89 与 -¥123.45 | 通过 |
| formatCents(undefined / 字符串 abc / NaN) | 均 ¥0.00（不产生 NaN 金额） | 通过 |
| 未勾选行 | 不计入件数与金额；优惠 = Σmax(0, 原价 − 现价) × qty | 通过 |

### 5.7 RUL-14 事件计数

| 操作 | 事件数变化 | 判定 |
|---|---|---|
| 首次 #/search?q=保温杯&sort=relevance&page=1 | +1（recorded=true） | 通过 |
| 切换排序（价格升序、销量） | 186 → 186 → 186 | 通过 |
| page=2 检索 | recorded=false，事件数不变 | 通过 |
| 3 秒内重复同词 | 第二次 recorded=false | 通过 |

### 5.8 其它对抗结论

- **搜索确定性**：同一输入两次结果顺序完全一致（attack 8.5、qa-extra H6）；排序切换不改变命中集合（H7）。
- **控制台**：已登录与未登录两种状态各遍历 14 条路由（含未知路由），**0 异常 0 console.error**（attack 13.1/13.2）。
- **断点**：360/390/768/1024/1280 五档 overflow 全为 0（attack 12.x）。
- **Modal**：Esc 关闭 + 焦点陷阱 + 关闭后焦点归还（modal.js:167-205；attack2 D2 实测 Esc）。
- **静态审查**：全仓无 TODO/FIXME/待补/敬请期待/lorem；无 console.log/debug；无 CDN 或非相对 import；core 与 api 顶层无 window/document/localStorage 访问（qa-extra K1–K3）。

---

## 6. 上游自述复核（逐条判定）

| 上游自述 | 我的独立复现 | 判定 |
|---|---|---|
| node tools/validate.mjs → 116 项断言 0 失败，退出码 0 | 实跑：输出「全部通过：116 项断言，0 失败」，退出码 0 | **成立** |
| node tools/e2e-render.mjs → 15/15 场景通过，退出码 0 | 实跑（--port 5199 --cdp 9460 --out .qa-qa）：「✓ 全部 15 个场景通过」，退出码 0 | **成立** |
| C 自建 .qa/probe.mjs 50/50 通过（未经验证） | 未复跑该脚本；其声明覆盖的账号链路、加购结算、强制引导、日周榜差异等由我独立用 attack/attack2/probe-* 复核，结论一致；其未覆盖的三处空白（引导第 3/4 步真实填写、忘记密码 UI、账号安全四项）已由我补齐并全部通过 | **成立（覆盖范围内的结论）** |
| 修复①：router.context() 未注入 store 导致 11 处 ctx.store 为 undefined | router.context() 键实测为 api,back,modal,navigate,refresh,replace,router,store,toast；登录后 #/cart 渲染出真实商品行（cart-line 数量=1） | **成立** |
| 修复②：onboarding.js 语法错误 | 浏览器中 import 该模块解析成功并导出 render/mount（function/function）；引导四步真机可走通 | **成立** |
| 修复③：.empty-state{display:flex} 覆盖 [hidden] | base.css:18 提供 [hidden]{display:none!important}；实测元素 hidden=true 后 display=none 且高度 0 | **成立** |
| 修复④：modal.confirm() 确认后不关闭 + 顶栏退出登录无效 | 1280px 点头像 → 菜单展开 → 退出登录 → Modal 打开 → 点确认后 Modal 消失、sxg:session 为 null、hash=#/login | **成立** |
| 03 文档已知限制：忘记密码三步未做真机验证 | 已由 attack2 C1–C7 真机验证：三步可达、错误码回跳、验证码不被非法密码消耗、成功展示该账号提醒、未设置提醒有独立分支 | **原空白已补齐并通过** |
| 03 文档称引导只验证了跳过 | 已由 attack2 A1–A11 与 B1–B3 补齐真实填写：邮箱落库 + 脱敏展示、自定义提醒语落库、密保问题与答案落库、完成页 4/4 | **原空白已补齐并通过** |
| 03 文档 3(e)：种子榜单只在清空后首次成立 | 复核成立：种子事件带 seed 标记，用户事件持续累积，日/周榜会被真实行为主导（设计如此，榜单仍由事件聚合） | **成立** |

---

## 7. 主代理定向补测（三处覆盖空白）结论

**空白 1 · 首登引导「邮箱 / 密码提醒」真实填写 → 通过（无缺陷）**

- A1/A2：昵称、密码真实保存并逐步推进（step 1 → 2 → 3）。
- A3：邮箱 a@b → 内联「邮箱格式不正确，例如 name@example.com」，停在 step 3。
- A4：邮箱 qa.verify@example.com 真实落库（sxg:users.email 实测），进入 step 4。
- A5/A6：提醒语 9 字与 51 字均内联「提醒语需 10–50 个字符」，停在 step 4。
- A7：提醒语「我常用的密码是生日加名字首字母」落库 passwordHint，type=text。
- **A8：完成页资料完善度 4 / 4**（摘要实测：昵称囤货达人9001 / 手机号139****9000 / 邮箱q***@example.com / 密码提醒我常用的密码是生日加名字首字母 / 资料完善度4 / 4）。
- A9/A10：个人中心与账号安全页均**脱敏展示**（q***@example.com、139****9000），完整邮箱不出现在页面文本中。
- B1–B3：第二轮选「密保问题 + 答案」→ 问题区展开、落库 type=question 且 question=你母亲的姓名是？、answer=mypet2024（小写），完成页 3 / 4（跳过邮箱）。

**空白 2 · 忘记密码整条 UI 链路 → 通过（无 P0/P1/P2 缺陷）**

- C1：第 1 步手机号 → 自动发码并进入第 2 步（59s 倒计时）。
- C2/C2b：第 2 步只校验格式；**验证码正确性在第 3 步提交时校验**，错误码被拒并回跳第 2 步（attempts 0→1，密码未被修改）。属延迟校验的设计取舍，已作观察项记录，不影响 R9 成立。
- C3/C4：改回正确码可再次进入第 3 步；非法新密码**本地拦截且验证码仍为 active**（未被消耗）。
- C5：重置成功后展示**该账号**的密码提醒。
- C6：新密码可登录、旧密码返回 PASSWORD_WRONG（演示账号密码已复原为 Sxg12345）。
- C7：未设置提醒的账号给出明确分支文案「该账号还没有设置密码提醒 / 登录后可在「个人中心 → 账号安全」中补充」，卡片 state=empty（非空白、非报错）。

**空白 3 · 账号安全页四项入口 → 通过（无缺陷）**

- D1：改昵称 / 改密码 / 换绑邮箱 / 改密码提醒 / 退出登录 / 注销账号 六项均存在且可见。
- D2：四个 Modal 均可打开（表单控件分别 1 / 3 / 2 / 5 个），**Esc 均可关闭**；换绑邮箱 Modal 含短信验证码与获取验证码（提示发到 138****8000）；改提醒 Modal 含「自定义提醒语 / 密保问题 + 答案」二选一与 5 个密保问题选项。
- D3：改昵称真实提交后落库（周末买手小林2）且 Modal 关闭。

---

## 8. 未验证 / 无法验证项与残余风险

1. **像素级与视觉美观**：本会话模型不具备图像输入能力，未做任何截图目视判断；布局结论全部来自 .qa-qa/outline-*.txt 的坐标与尺寸以及 DOM 实测。视觉层次、间距美感、图标对齐**未验证**。
2. **键盘 Tab 全链路顺序**：只验证了 skip-link 存在、label 关联完整、Modal 焦点陷阱与 Esc，**未逐站验证 Tab 顺序**。
3. **对比度**：未实测任何前景/背景色的 WCAG 对比度（R13 要求 ≥4.5:1）；tokens.css 注释中的数值未被采信。
4. **屏幕阅读器**：未在 NVDA/JAWS/VoiceOver 中验证播报；重复 id（QA-03）会实际影响 aria-describedby 的解析，属已知残余风险。
5. **跨浏览器**：全部证据来自 Chrome 152 headless；未验证 Firefox / iOS Safari / Android Chrome。
6. **真实触屏手势**：只做了 click 派发，未验证长按、滑动、双击缩放。
7. **prefers-reduced-motion**：未验证动画降级表现。
8. **并发多标签页**：store.initCrossTab（storage 事件）只做了代码审查，未做双标签实测。
9. **localStorage 配额耗尽**：用 setItem 抛异常模拟验证了降级路径，未在真实配额耗尽场景验证。
10. **服务端与部署**：只验证本机 127.0.0.1 与局域网地址打印，未验证 HTTPS / 反向代理 / 子路径部署。
11. **检索性能**：只在 18 条商品上验证（P95 < 5ms）；上万条时的复杂度未验证（03 号文档已声明为已知限制）。

---

## 9. 回归验证步骤（修完后照做即可确认）

> 前置：Windows PowerShell，工作目录 C:\shuangxiugou。全过程约 12 分钟。

    # ① 起服务（独立端口，避免与开发服务冲突）
    $env:PORT='5199'
    Start-Process node -ArgumentList 'server.mjs' -WorkingDirectory 'C:\shuangxiugou' -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 2

    # ② 纯逻辑断言（应为 116/116，退出码 0）
    node tools/validate.mjs

    # ③ 本人补充的对抗性断言（当前 107 项中 1 项失败 = QA-08；修 QA-08 后应 0 失败）
    node tools/qa-extra.mjs

    # ④ 无头渲染 15 场景（退出码 0，输出到独立目录）
    node tools/e2e-render.mjs --port 5199 --cdp 9460 --out .qa-qa

    # ⑤ 浏览器对抗脚本（当前 81 项中 6 项失败与 30 项中 2 项失败；修完 QA-01..05 后应 0 失败）
    node .qa-qa/attack.mjs  --port 5199 --cdp 9461 --out .qa-qa
    node .qa-qa/attack2.mjs --port 5199 --cdp 9462 --out .qa-qa

    # ⑥ 定点回归（逐条对应本报告缺陷）
    node .qa-qa/probe-f.mjs          # QA-05 结算预填 / QA-07 榜单键盘 / 订单空态与示例态
    node .qa-qa/probe-e.mjs          # QA-03 重复 id
    node .qa-qa/probe-traversal.mjs  # QA-14 静态文件暴露与穿越防护
    node .qa-qa/probe-i.mjs          # R1 注册内联报错 / CR01-1 首屏自检

    # ⑦ 收尾：结束 ① 启动的 node 进程（按返回的 PID）

**验收阈值建议**：② 与 ④ 必须退出码 0；③ 与 ⑤ 在修复 QA-01..05、QA-08 后应为 0 失败；其余 P3 项由主代理裁决是否本轮修。

---

## 10. 对上游产物的调整点（文档与实际代码不一致之处）

| # | 上游文档 | 文档表述 | 实际代码 | 建议 |
|---|---|---|---|---|
| 1 | 01b §5.2 / §9.2 | normalizeChars 返回与输入长度严格相等的字符串，高亮下标即原文下标 | 对代理对字符（emoji）不保长：'😀a' 变成 2 个字符 | 修实现（按 UTF-16 码元迭代）或修订文档并注明 emoji 不保证保长（QA-08） |
| 2 | 01b A4 | 周末主题与倒计时载体改为分类页顶部与商品详情页周末特惠区 | 两页均无该区块；主题与倒计时仅出现在个人中心「我的周末」卡 | 二选一：补实现，或在 01b 与 03 中登记载体变更（QA-09） |
| 3 | 01b §7.6.2 | 窗口切换按钮左右方向键可在两个窗口按钮间切换并立即生效 | 监听只绑到「日榜」按钮，切到周榜后左右键失效 | 修实现（事件委托到 .rank-switch）（QA-07） |
| 4 | 01b §8.2 | p-1016「轻量缓震跑步鞋」categoryId 为 cat-digital | 实现为 cat-sport（03 号文档 A5 已登记，理由是避免空分类） | 采信实现；建议回写 01b 或标注被 03 覆盖 |
| 5 | 01 §6.7 / 02 数据模型 | 收货信息键 sxg:receiver（未说明是否按用户隔离） | 实现为全局单键，跨账号共享且不随注销清理 | 明确为 sxg:receiver:用户 id 并写进 02 的 schema（QA-01） |
| 6 | 03 §3 / §8 已知限制 | 「忘记密码三步未做真机验证」「引导只验证了跳过」 | 两项均已由本人在真实浏览器中补齐验证并通过 | 下一版 03 可移除这两条已知限制，并注明由 04 号报告覆盖 |

**另有三处小口径不一致（已在缺陷表或本节登记）**：money.js:91 注释写「6.3 折」而实算 6.27 折（QA-12）；not-found.js:19 依赖 router 未下传的 params.query.from，导致 404 页请求地址恒空（QA-11）；RUL-07 黑名单为大小写敏感比较，/LOGIN 未被拦截（实际只落到 404 页，无安全问题，建议转小写比较）。

---

## 11. 附：本人新增与使用的测试资产

| 文件 | 说明 | 运行方式 | 最近一次结果 |
|---|---|---|---|
| tools/qa-extra.mjs | **新增交付**：零依赖对抗性断言套件（存储对抗 / 校验边界 / RUL-06 与 RUL-07 / 金额 / 验证码状态机 / 密码锁定 / 检索 / 榜单 / mock-api 端到端 / 静态审查），共 107 项 | node tools/qa-extra.mjs | 107 项，1 失败（H2 对应 QA-08），退出码 1 |
| .qa-qa/attack.mjs | 浏览器对抗主脚本（81 项：修复复验 / 守卫绕过 / 开放重定向 / 验证码生命周期 / 密码锁定 / 找回密码 / 金额 / 搜索事件 / 榜单 / 引导 / 注销残留 / 断点 / 控制台 / XSS / 可访问性 / 存储降级） | node .qa-qa/attack.mjs --port 5199 --cdp 9461 --out .qa-qa | 81 项，6 失败（QA-01、02、03、04），退出码 1 |
| .qa-qa/attack2.mjs | 主代理定向补测脚本（30 项：引导真实填写 / 密保问题分支 / 忘记密码 UI / 账号安全入口 / 移动端顶栏） | node .qa-qa/attack2.mjs --port 5199 --cdp 9462 --out .qa-qa | 30 项，2 失败（均等于 QA-02），退出码 1 |
| .qa-qa/probe-c 至 probe-i、probe-traversal | 定点探针（验证码校验时机、重复 id、结算预填、CR01-9 守卫、注册内联报错、首屏自检、原始路径穿越） | node .qa-qa/probe-*.mjs | 见 §5、§7 引用 |
| .qa-qa/attack-report.json、attack2-report.json、e2e-report.json、outline-*.txt、attack-log.txt、attack2-log.txt | 原始证据（JSON + 布局大纲 + 完整控制台输出） | — | 保留于 .qa-qa/（.gitignore 已忽略） |

> 本报告未修改任何业务代码；tools/qa-extra.mjs 为新增测试文件。收尾已结束本人启动的 node 静态服务器与全部 Chrome 无头实例。



