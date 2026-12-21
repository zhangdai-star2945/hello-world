# 双休购物 · 微信小程序迁移方案（31）

> 文档编号：31｜版本：v1.0｜作者：技术调研子代理（miniprogram-scout）｜工作区：`C:\shuangxiugou`
> 上游：`docs/02-architecture.md`（页面/组件/存储键唯一口径）、`docs/11-apk-plan.md`（同类迁移先例）
> 性质：**纯调研与方案，不含业务代码**。所有结论标注官方文档出处；官方未明说的写「未查到」或标「推断」。
> 调研时间：2026-12-12｜官方文档最后编辑日期以各条目括注为准。

---

## 一、结论速览

| 判定性问题 | 结论 | 依据强度 |
|---|---|---|
| 能否像打包 exe/apk 那样"把现有网页塞进小程序"？ | **不能。** 三条独立阻断，任意一条都足以否决，详见 §2.1 | 官方文档明确 |
| 是否必须原生重写？ | **必须原生重写**。`web-view` 路线对**个人主体**完全不可用；对非个人主体也要求「公网 + ICP 备案的 https 域名 + 后台配置业务域名」，我们当前**没有后端、没有域名**，等于要先补一整套托管才能谈"塞网页" | 官方文档明确 |
| 无后端能否跑？ | **能。** 纯本地 `wx.setStorageSync` 不需要域名、不需要 `wx.request`；不使用网络 API 无任何副作用 | 官方明确（API 层面）+ 推断（"无副作用"） |
| 数据够不够存？ | **够。** 单 key 1MB / 总量 10MB；本项目 30+ 键均为 KB 级（`sxg:factory:lines` 上限 500 行） | 官方文档明确 |
| 体验版需要什么？ | AppID + 微信开发者工具 + **项目成员里的「开发者」权限** + 上传 → 后台「版本管理 → 开发版本 → 设为体验版」；**体验版不走审核**（审核只针对发布上线） | 官方文档明确 |
| 体验版是否也要审核？ | **不需要。** 审核是「提交审核 → 发布」这一支流程的前置；体验版是从**开发版本**里挑一份 | 官方文档明确（版本定义与流程图） |
| 个人主体能否做交易/收款？ | **不能。** ①个人主体类目表中**没有**「电商平台 / 商家自营」任一类目；②个人主体**不能微信认证**→**不能申请微信支付**；③个人主体**不能用 web-view**。唯一例外是「工具」类目下的**虚拟支付**（虚拟道具、月限额 10 万），**不适用于实物电商** | 官方文档明确 |
| 上架是否还要备案？ | **要。** 自 2023-09-01 起，未上架小程序须完成备案后才可上架 | 官方文档明确 |

**一句话路线**：先用**企业/个体工商户主体**注册小程序 → **原生重写**（`core/*` 纯逻辑层约 1/3 代码可原样复用）→ 主包放浏览与账号链路、交易与生产端拆分包 → 上传设为体验版给验收方试用 → 备案 + 类目 + 支付资质齐了再谈上线与商业化。

---

## 二、运行环境与小程序的硬约束（逐条带官方文档 URL）

### 2.1 「塞网页」为什么不行（决定性）

`web-view` 组件的 `src` 属性说明原文：

> webview 指向网页的链接。**可打开关联的公众号的文章，其它网页需登录小程序管理后台配置业务域名。**
> —— <https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html>

同页功能描述原文：

> 承载网页的容器。会自动铺满整个小程序页面，**个人类型的小程序暂不支持使用。**

业务域名文档原文：

> 目前小程序内嵌网页能力**暂不开放给个人类型账号**和小游戏账号。
> 域名只支持 https 协议，**不支持 IP 地址**；业务域名需**经过 ICP 备案**，新备案域名需 24 小时后才可配置；配置业务域名后，可打开任意合法的子域名。
> —— <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html>

另两条限制（同 web-view 页 Bug & Tip）：

> 每个页面只能有一个 web-view，web-view 会自动铺满整个页面，并覆盖其他组件。
> 网页内 iframe 的域名也需要配置到域名白名单。
> web-view 网页与小程序之间**不支持除 JSSDK 提供的接口之外的通信**。

**推论（逐条对得上我们的现状）**：
1. **不能加载本地 HTML**：`src` 只能是 https 公网链接，且该域名要在后台配置；`localhost`/`IP`/`file://` 一律不合法（域名文档明写"不支持 IP 地址"，网络文档明写"域名不能使用 IP 地址…或 localhost"）。
2. **不能"内嵌打包"**：小程序代码包（≤2M/包）里的 HTML 无法作为 `src` 被加载 —— 官方无任何"本地/内嵌 HTML"的加载方式，`src` 语义就是远程链接。
3. **必须有可公网访问、已备案、https 的域名**：业务域名要求「开发者可控制、能放置校验文件到域名根目录」，实质是一个**需要托管的站点**。我们就得先有 H5 托管，这与"无后端纯本地"直接冲突。
4. **个人主体连这条路都被封死**：`web-view` 与业务域名能力对个人类型账号**一概不开放**。

**所以"把网页塞进小程序"不存在第三条中间态**：要么托管 H5（`web-view`，需主体+域名+备案），要么原生重写，要么混合（原生为主 + 少量 H5 页）。

### 2.2 运行环境：逻辑层与渲染层分离，无 DOM / BOM

> 网页开发中，脚本任务和渲染任务是互斥的……而在小程序中，二者是分开的，分别运行在不同的线程中，分别称为**逻辑层**和**视图层**。
> 视图层的界面使用了 WebView 进行渲染；逻辑层采用单独的 JS 运行时来运行 JS 脚本。
> 逻辑层运行在不同于视图层的独立 JS 运行时中，因此**并不能直接使用 DOM API 和 BOM API**。这一区别导致 jQuery、Zepto 等在小程序中无法运行。同时逻辑层的 JS 运行时与 NodeJS 也不尽相同，一些 NPM 的包在小程序中也是无法运行的。
> —— <https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/>

运行环境对照（同页）：iOS＝JavaScriptCore + WKWebView；Android＝V8 + chromium 定制内核；开发者工具＝NWJS/Electron + Chrome WebView。

**对我们代码的直接后果**（按 `docs/02-architecture.md` 的契约对照）：

| 现有依赖 | 小程序里 | 影响文件 |
|---|---|---|
| `render(params, ctx) → HTMLElement` | **无对应物**。小程序页面是 WXML 模板 + `data` | 17 个 `pages/*` 全部 |
| `mount()` 命令式 DOM 组装 | 改为 `onLoad/onShow` 里 `setData` 驱动 | 17 个页面 + 21 个组件 |
| `addEventListener` / `closest` / `dataset` 事件委托 | 改为 `bind:tap`（冒泡）/ `catch:tap`（阻断） + `e.currentTarget.dataset` | 全量 |
| `core/dom.js`（`h/qs/qsa/on/delegate/svgIcon`） | **整个模块作废** | 1 个 core 模块 + 全部调用方 |
| `document.body.style.overflow`（抽屉滚动锁） | 无 `body`，需用 `catchtouchmove` | `components/filter-panel.js` |
| `document.activeElement` / 焦点陷阱 / Esc 关闭 | 无对应语义，需重新设计 | `components/modal.js`、`tabbar.js`、`field.js` |
| `window.matchMedia('(min-width:1024px)')` | **无 matchMedia**，用 `wx.getWindowInfo()` | `category.js`、`product-detail.js`、`filter-panel.js` |
| `window.history.replaceState`（页面内步进/排序不污染历史） | 无 history API，用 `setData` 本地状态或 `wx.navigateTo` | `login/onboarding/forgot/search/category/product-detail` |
| `URLSearchParams` 解析 hash query | 页面参数走 `onLoad(options)`，无需自己解析 | `router.js` 整层 |

> **正面结论（很重要）**：`core/*` 顶层不碰 `window/document` 是既有铁律（见 `02-architecture.md` §2 禁止事项），所以 `constants / validators / security / domain / money / search / ranking / plan / plan-engine / period / demand / forecast / market / production / linkage` 这批**纯逻辑模块可以在小程序里原样复用**（除 `core/dom.js`）。这是本次迁移最大的成本节省点。

### 2.3 生命周期：后台 5 秒挂起、30 分钟销毁

> 小程序进入「后台」状态一段时间后（目前是 **5 秒**），微信会停止小程序 JS 线程的执行，小程序进入「挂起」状态。
> 当小程序进入后台并被「挂起」后，如果很长时间（目前是 **30 分钟**）都未再次进入前台，小程序会被销毁。
> 无论如何，页面中的状态并不会被保留……
> —— <https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/operating-mechanism.html>

**后果**：定期购的「计划时钟」(`sxg:clock:<userId>`) 与 `setInterval` 计时器**不能依赖内存**。现有 `mount()` 返回 cleanup 清理 `setInterval` 的约定，在小程序里必须改成：**打开页面时按时间戳重算**，而不是靠心跳。这与我们 `core/domain.js` 里"倒计时基于 `sentAt` 时间戳计算"的既有设计一致，可直接沿用。

### 2.4 视图层 WXML / WXSS

WXML 要点（<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/>）：数据绑定 `{{}}`、列表 `wx:for`、条件 `wx:if/wx:elif/wx:else`、模板 `<template name/is/data>`。

事件系统（<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/event.html>）：`bind:tap` 冒泡、`catch:tap` 阻断冒泡、`e.currentTarget.id`、`e.target.dataset`；文档明示"`bind` 后的 `:` 多数情况下可以省略，但这是过时的写法，已不推荐"。

**WXSS 的硬限制**（<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxss.html>）：

> WXSS 支持绝大多数 CSS 选择器，但有个别例外：**属性名选择器 `[...]` 不会生效**；**不支持带参数的伪类和伪元素选择器**。
> 从最佳实践上看，在编写样式表时只推荐使用 class 选择器。

**这一条击中我们现有样式的要害**：代码里大量用 `[data-role="product-card"]`、`[data-action="add-to-cart"]`、`[data-error-for]` 这类属性选择器（见 `02-architecture.md` §3.13 组件契约）。WXSS 下**必须改为 class 选择器**，即"样式层重写"，不是"拷过去"。

其余 WXSS 事实：支持 `@import`；`app.wxss` 为全局样式；长度单位 `rpx`（750 基准）与 `vw`，官方**建议优先用 `vw` 并联合 Media Query**，且"不建议滥用基于屏幕宽度比例的单位"（折叠屏/平板/PC）。

### 2.5 数据缓存：单 key 1MB、总量 10MB

> 单个 key 允许存储的最大数据长度为 **1MB**，所有数据存储上限为 **10MB**。
> 需要存储的内容：只支持原生类型、Date、及能够通过 `JSON.stringify` 序列化的对象。
> **storage 应只用来进行数据的持久化存储，不应用于运行时的数据传递或全局状态管理。启动过程中过多的同步读写存储，会显著影响启动耗时。**
> 除非用户主动删除或因存储空间原因被系统清理，否则数据都一直可用。
> —— <https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorageSync.html>

**注意最后一句**：数据**不是绝对持久**，会被系统清理。对"订单"这类数据这是真实风险（见 §8）。

同步/异步区别（官方 API 命名即语义，未在 setStorageSync 页逐字比较，标注为**推断**）：`wx.setStorageSync` 同步阻塞、失败抛异常（文档示例 `try/catch`）；`wx.setStorageAsync`/`wx.setStorage` 异步回调、有 `success/fail`。本项目 `api/storage.js` 的 `set()` 返回布尔表示成功与否，映射到同步版需 `try/catch`。

`wx.getStorageSync` / `wx.removeStorageSync` / `wx.clearStorageSync` / `wx.getStorageInfoSync`（返回 `keys`、`currentSize`、`limitSize`）—— 其中 `getStorageInfoSync` 正是我们做**容量水位监控**的抓手（见 §6）。

### 2.6 网络：域名白名单、https、ICP 备案

> 每个微信小程序需要事先设置通讯域名，小程序只可以跟指定的域名进行网络通信。
> 域名只支持 https 和 wss 协议；域名不能使用 IP 地址…或 localhost；域名必须经过 **ICP 备案**；不支持配置父域名，使用子域名；`wx.request` 最大并发 10 个。
> —— <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html>

**对我们**：本项目全程不用 `wx.request`，因此**上述白名单与备案要求不触发**（不配服务器域名即可）。开发期也无需开启"不校验请求域名"选项。

### 2.7 分包与体积上限

> 目前小程序分包大小有以下限制：
> - **整个小程序所有分包大小不超过 30M**（服务商代开发的小程序不超过 20M）
> - **单个分包/主包大小不能超过 2M**
> 打包原则：`subPackages` 配置路径外的目录将被打包到主包；**tabBar 页面必须在主包内**；分包根目录不能是另一个分包的子目录。
> 引用原则：packageA **无法** require packageB 的 JS，但可以 require 主包与自己的；packageA 无法使用 packageB 的资源。
> —— <https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages.html>（最后编辑 2026-06-16）

`app.json` 里 `subPackages`（也接受 `subpackages`）每项字段：`root / name / pages / independent / entry`（<https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html>）。

**对我们**：`tabBar` 五项（首页/分类/购物车/订单/我的）**必须在主包**。JS 代码量本身不大（纯文本），2M 主要防的是图片资源 —— 本项目用 emoji/SVG 内联图标，反而有利。

### 2.8 上传与体验版

版本定义（<https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/release.html>）：

> **开发版本**：使用开发者工具，可将代码上传到开发版本中。开发版本只保留每人最新的一份上传的代码。
> **体验版本**：可以选择某个开发版本作为体验版，并且选取一份体验版。
> **审核中版本**：只能有一份代码处于审核中。
> **线上版本**：线上所有用户使用的代码版本。

发布流程（同页）：**预览 → 上传代码 → 提交审核 → 发布**。上传成功后在「小程序管理后台 - 版本管理 - 开发版本」可找到该版本，"可以将这个版本设置**体验版**或者是**提交审核**"。

权限（同页成员管理表）：**开发者权限**＝"可使用小程序开发者工具及开发版小程序"；**体验者权限**＝"可使用体验版小程序"；**开发管理**＝"小程序提交审核、发布、回退"。

成员名额（<https://developers.weixin.qq.com/miniprogram/introduction/> §2.4）：

> 个人主体小程序最多可绑定 **15 个项目成员，15 个体验成员**。
> 未认证、未发布非个人的小程序最多可绑定 30 个项目成员，30 个体验成员。
> 已认证未发布/未认证已发布非个人的小程序最多可绑定 60 个项目成员，60 个体验成员。
> 已认证已发布非个人的小程序最多可绑定 90 个项目成员，90 个体验成员。

### 2.9 账号、认证、类目与备案

> **个人类型账号暂不支持微信认证。**
> **已认证的小程序可申请微信支付。**
> —— <https://developers.weixin.qq.com/miniprogram/introduction/> §四、§五

> 微信小程序须完成**备案**后才可上架（2023-09-01 起，未上架小程序）
> —— <https://developers.weixin.qq.com/minigame/product/record/record_guidelines.html>

个人主体开放类目（<https://developers.weixin.qq.com/miniprogram/product/material/>，最后编辑 2026-12-10）**逐节核对**，个人主体只有这几大类：物流服务（仅查件、装卸搬运）、教育服务（仅教育信息展示）、生活服务（丽人/家政/婚庆）、餐饮服务（仅餐厅排队）、旅游服务（仅出境WiFi）、**工具**（记账/日历/天气/办公/图片处理/计算器/**报价、比价**/信息查询/**预约、报名**/健康管理/备忘录）、商业服务（律师/企业管理/会展/摄影/公关/环保回收）、体育（体育培训/在线健身）。

**→ 个人主体类目表中不存在「电商平台」「商家自营」「食品」「生鲜」「百货/超市」等任何可承载实物交易的类目。** 对照非个人主体表：相关类目在「电商平台」「商家自营」等分组下，且普遍要求营业执照 + 前置资质。

个人主体虚拟支付的例外（<https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person.html>）：

> 开通条件：个人主体 + 服务类目含「**工具**」+ 已完成小程序认证、备案；**月支付限额 10 万元**；只做**道具直购**（虚拟商品）；需**服务端**（签名、发货推送、查单）。

**→ 该能力与"卖实物生鲜"无关，且仍需服务端，不能作为 P4 商业化的通道。**

---

## 三、三条候选路线对比

### 路线①：`web-view` + 托管 H5

| 维度 | 评估 |
|---|---|
| **可行性** | **个人主体：0（不可行）** —— `web-view` 与业务域名均"不开放给个人类型账号"。**非个人主体：技术上可行，但前置重**：需 https 域名 + ICP 备案（新备案 24h 后才能配）+ 后台配业务域名 + 放校验文件到域名根目录 + 静态托管。 |
| **工作量** | 代码改动小（基本不用改），但要新增**一整套托管与备案**：域名采购、ICP 备案（周期以管局为准，数天到数周）、HTTPS 证书、CDN/对象存储、校验文件部署、发布流水线。**运维成本从 0 变成持续存在**。 |
| **维护成本** | 中：一份代码两端跑，但有 H5 与小程序两套发布节奏；`web-view` 内只能调 JSSDK 白名单接口（无 `wx.login`、无 `wx.requestPayment`），**交互断层**。 |
| **体验** | **差**。官方限制：每页只能一个 `web-view`、自动铺满并**覆盖其他组件**（→ 无法保留原生 tabBar / 自定义导航）、网页与小程序"不支持 JSSDK 之外的通信"（→ postMessage 只在后退/销毁/分享/复制链接时触发，**不能实时通信**）、返回手势与小程序的返回语义易冲突。 |
| **合规** | 需 ICP 备案；个人主体直接出局。 |

### 路线②：原生重写（WXML/WXSS/JS）

| 维度 | 评估 |
|---|---|
| **可行性** | **可行，且是唯一对所有主体都成立的路线。** 无后端、纯 `wx.setStorageSync` 完全成立。 |
| **工作量** | 大但**可分解、可复用**：`core/*` 纯逻辑（15 个模块，除 `dom.js`）原样复用；`api/*` 的业务逻辑可复用、存储门面重写；**17 页面 + 21 组件 + 11 CSS 文件必须重写**。详见 §5。 |
| **维护成本** | **最高性价比**：两个端各有独立实现，但逻辑层共享；无服务器、无域名、无证书，运维为零。 |
| **体验** | **最好**。原生 tabBar、原生导航、原生下拉刷新、`wx.setStorageSync` 无网络等待 —— 对"周末集中采购"这种低频重决策场景尤其重要。 |
| **合规** | 只需小程序自身备案 + 对应类目资质；不涉及 web-view 限制。 |

### 路线③：混合（部分页面原生 + 部分 H5）

| 维度 | 评估 |
|---|---|
| **可行性** | 同路线①的**主体与域名门槛**（个人主体依旧不可行）。适合"原生壳 + 少数重表单/富文本页用 H5"。 |
| **工作量** | 中；但要同时维护两套技术栈 + 通信桥（postMessage 时机受限）。 |
| **维护成本** | 高：两套发布、两套调试、跨端状态同步（H5 拿不到小程序 storage，需域名内另一套存储 → **数据割裂**）。 |
| **体验** | 中：主链路原生，H5 页有白屏与返回栈问题（官方提示 iOS 链接含中文会白屏，建议 `encodeURIComponent`）。 |
| **合规** | 同路线①（需备案域名 + 业务域名配置）。 |

### 三路线横向对比

| 维度 | ① web-view+H5 | ② 原生重写 | ③ 混合 |
|---|---|---|---|
| 个人主体可用 | ❌ | ✅ | ❌ |
| 需要后端/域名 | ✅ 必须要 | ❌ 不需要 | ✅ 部分需要 |
| 代码改动量 | 极小 | 大 | 中 |
| 体验 | 差 | 最好 | 中 |
| 运维负担 | 高（域名/证书/备案/托管） | 零 | 中高 |
| 数据一致性 | ❌ 与现有 localStorage 不通 | ✅ 可设计迁移 | ❌ 割裂 |
| **结论** | 不选 | **选** | 备选（仅当未来出现"必须复用 H5 富文本"页面） |

---

## 四、推荐路线与理由

**推荐路线②：原生重写。** 四条理由，按决定性排序：

1. **主体约束是硬天花板**：若以个人主体起步（最省事、300 元认证费都省），路线①③**在合规上就不存在**。选②可让"哪天真要做"与"今天先做出来"不冲突 —— 主体可以后升级，代码不用推倒。
2. **无后端是本项目最大资产，而路线①会把它变成负债**：路线①强制引入域名 + ICP 备案 + 托管 + 证书，等于为了"少写页面"去新增一套必须长期维护的生产设施。本项目零依赖零构建的价值正好在②里被放大。
3. **逻辑层可复用约 1/3，成本被显著摊薄**：`core/*` 的 `money/validators/security/domain/search/ranking/plan/plan-engine/demand/forecast/production/linkage/period/market/constants` 全部是纯函数、顶层不碰 `window/document`，可原样搬入小程序 `utils/`。**重写的是"表现层"，不是"业务层"。**
4. **体验决定留存**：本项目核心场景是"周末前一次性把一周的采购定下来"，页面多、表单多、状态多。`web-view` 自动铺满覆盖组件、无原生 tabBar、postMessage 时机受限，会让整条链路显得"卡顿且不像小程序"。

**分阶段策略（建议）**：

- **阶段 A（本次目标：体验版）**：只做浏览与账号链路（P0/P1），数据层用 `wx.setStorageSync`，**不上支付、不上真实交易**。体验版不需要审核，可随时给验收方试用。
- **阶段 B**：补齐交易（购物车/订单）与定期购（计划/预定），仍为"本地记账式下单"（与现状一致，无后端）。
- **阶段 C（P4 商业化前置）**：升级为**企业/个体工商户主体** → 微信认证 → 选「商家自营」类目 + 资质 → 申请微信支付 → 引入后端。**这一步是主体与后端的双重升级，不是代码问题。**

---

## 五、功能同步清单（按优先级）

依据 `docs/02-architecture.md` §4 路由表（13 条路由 / 17 个页面文件）与现有模块清单。优先级口径：**P0＝没有它体验版不可演示；P1＝核心链路完整；P2＝业务闭环；P3＝可延后**。

### P0 · 体验版最小可演示集（浏览 + 账号）

| # | 页面/能力 | 现有文件 | 迁移要点 | 复杂度 |
|---|---|---|---|---|
| 1 | 应用壳 / tabBar / 导航 | `main.js` `components/header.js` `components/tabbar.js` | `app.json` 的 `tabBar` 五项（**必须在主包**）；自定义导航用 `navigationStyle: custom` | 中 |
| 2 | 首页（搜索引擎式） | `pages/home.js` | `setData` 驱动；搜索框 `bindinput` + 防抖 | 中 |
| 3 | 搜索结果 | `pages/search.js` | `<mark>` 高亮 → WXML 里用 `rich-text` 或分段 `text` 节点渲染（无 `createTextNode`） | **高** |
| 4 | 分类 | `pages/category.js` | `matchMedia` → `wx.getWindowInfo()`；抽屉用 `catchtouchmove` 锁滚动 | 高 |
| 5 | 商品详情 | `pages/product-detail.js` | 规格联动（`core/linkage.js` 可复用）、图片 emoji 直出 | 中 |
| 6 | 登录（双 Tab） | `pages/login.js` | 表单 + 验证码倒计时（时间戳驱动，可直接复用 `core/domain.js`） | 中 |
| 7 | 注册 | `pages/register.js` | 同上 + 协议勾选 | 低 |
| 8 | 引导（4 步） | `pages/onboarding.js` | `history.replaceState` → 本地 `step` 状态 | 中 |
| 9 | 找回密码（3 步） | `pages/forgot-password.js` | 同上 | 中 |
| 10 | 404 / 协议页 | `pages/not-found.js` | 无路由兜底 → `app.json` 无此概念，用 `wx.redirectTo` 到空态页 | 低 |
| 11 | Toast / Modal / Field | `components/toast.js` `modal.js` `field.js` | **最大化改造**：Modal 的焦点陷阱/Esc/遮罩全部无对应物，改为 `wx.showModal` 或自绘 + `catchtap` | **高** |
| 12 | 商品卡 / 骨架屏 / 空态 | `product-card.js` `skeleton.js` `empty-state.js` | 改为自定义组件（`Component()` + WXML） | 低 |
| 13 | 数据层 | `api/storage.js` `api/mock-api.js` | localStorage → `wx.setStorageSync`（见 §6） | 中 |

### P1 · 交易链路（本地记账式，无支付）

| # | 页面/能力 | 现有文件 | 迁移要点 |
|---|---|---|---|
| 14 | 购物车 | `pages/cart.js` | 整数分合计走 `core/money.js`（**原样复用**）；勾选/步进器改 `bindtap` |
| 15 | 订单（5 个筛选 Tab） | `pages/orders.js` | 状态机 `ORDER_STATUS` 复用；列表长 → 用 `recycle-view` 或分页 `setData` |
| 16 | 结算 Modal / 收货信息 | `components/modal.js` `api/mock-api.js#saveReceiver` | 收货信息按账号隔离的键 `sxg:receiver:<uid>` 保留 |
| 17 | 个人中心 / 账号安全 | `pages/profile.js` `settings-security.js` | 6 项账号操作 Modal 复用改造后的 Modal |

### P2 · 定期购与生产端（业务差异化）

| # | 页面/能力 | 现有文件 | 迁移要点 |
|---|---|---|---|
| 18 | 定期购列表 / 编辑器 | `pages/plans.js` `pages/plan-editor.js` | `core/plan.js` `plan-engine.js` **原样复用**；计划时钟按时间戳重算（§2.3） |
| 19 | 预定（preorder） | `api/plan-api.js` `sxg:preorders:<uid>` | 键名保持不变，便于双端数据对照 |
| 20 | 生产端看板 | `pages/factory.js` | 行表 `MAX_LINES=500` → 注意 `setData` 单次数据量（官方建议单次 <1MB，此处量级安全） |
| 21 | 商品管理（B 端） | `pages/products-admin.js` | 表单密集；建议后续拆分包 |
| 22 | 批次证明 | `api/product-admin-api.js` `sxg:factory:batches` | **只存结构化信息 + 文件名**（现有约束），无二进制 → 小程序同样不能存 base64 |
| 23 | 需求/预测/市场 | `core/demand.js` `forecast.js` `market.js` | 纯函数，原样复用，只重写渲染 |

### P3 · 可延后

- 榜单日/周切换的动画、匹配度高亮微交互、`prefers-reduced-motion`（WXSS 支持媒体查询，但小程序无此用户偏好暴露，标注**推断**，可用系统"减弱动态效果"另判）。
- 跨标签页同步（`store.js#initCrossTab` 监听 `window.storage`）→ **直接删除**，小程序无此概念。

### 工作量结构（估算，**推断**，非官方数据）

| 工作包 | 内容 | 估算 |
|---|---|---|
| W1 基础设施 | `app.json`/分包规划/自定义导航/请求层（空）/`utils/` 落位 | 3–5 人日 |
| W2 状态层 | `store.js`（订阅+局部重渲染）→ `setData` 数据流重构 | 4–6 人日 |
| W3 数据层 | `api/storage.js` → `wx.setStorageSync` 门面 + 容量监控 + 迁移工具 | 3–4 人日 |
| W4 组件层 | 21 个组件 → 自定义组件（Modal/Field/FilterPanel 三个最重） | 8–12 人日 |
| W5 页面层 | 17 个页面 WXML/WXSS/JS | 15–22 人日 |
| W6 样式层 | 11 个 CSS → WXSS（**去属性选择器** + tokens 变量保留 + 断点降级） | 4–6 人日 |
| W7 逻辑复用 | `core/*` 14 个纯模块搬运 + 单测改造 | 2–3 人日 |
| W8 测试 | 46 个 e2e 场景重建（`miniprogram-automator`） | 8–12 人日 |
| **合计** | | **≈ 47–70 人日** |

> 对照 `docs/11-apk-plan.md` 的同类经验：**真正被低估的不是页面数量，而是 W2+W4+W6 这三块"表现层重写"**（约 16–24 人日，占 1/3），它们不产生任何新功能，却必须做完才能跑起来。

---

## 六、数据层迁移方案

### 6.1 键映射表（`localStorage` → `wx.setStorageSync`）

**结论：键名与结构完全不变**，只换存储实现。这样双端数据可逐键对照，也便于未来做"导出→导入"。

| 现有键（`sxg:` 前缀） | 结构 | 单键规模（估） | 迁移注意 |
|---|---|---|---|
| `sxg:meta` | `{schemaVersion,seededAt,appVersion}` | <1KB | 迁移判定依据，**必须先读** |
| `sxg:users` | `User[]` | KB 级 | 含 `passwordHash`（`sxh1$salt$hash`）；小程序端**建议保留**（纯本地演示），但要在文档注明"非加密存储" |
| `sxg:session` | `{token,userId,remember,issuedAt,expiresAt}` | <1KB | ⚠️ **原设计勾选"记住我"存 localStorage（30 天）、未勾选存 sessionStorage（2 小时）**；小程序**无 sessionStorage** → 见 6.3 |
| `sxg:products` | 18 条 `Product[]` | 约 20–40KB | 最大单键之一，**远低于 1MB** |
| `sxg:categories` | 6 条 | <2KB | — |
| `sxg:deals` | 2 条（静态部分） | <2KB | 时间窗按当前周动态算，不落盘（保持不变） |
| `sxg:cart:<uid>` | `CartLine[]` | KB 级 | 行含价格快照 |
| `sxg:orders:<uid>` | `Order[]` | 每单 1–2KB | ⚠️ 会持续增长；见 6.4 容量策略 |
| `sxg:code:<scene>:<phone>` | `CodeState` | <1KB | 4 场景独立；TTL 5 分钟 |
| `sxg:lock:<phone>` | 并入 User | — | 兼容旧键名 |
| `sxg:receiver:<uid>` | `{name,phone,address}` | <1KB | 按账号隔离（PII，勿改回全局键） |
| `sxg:events:search` / `sxg:events:deal` | 各保留 500 条 | 几十 KB | 已自带上限，OK |
| `sxg:search-history` | `string[]` ≤8 | <1KB | — |
| `sxg:plans:<uid>` / `sxg:plan-logs:<uid>` / `sxg:plan-pending:<uid>` | 见 `plan-api.js` | KB 级 | 时钟按 `sxg:clock:<uid>` |
| `sxg:clock:<uid>` | 模拟时钟 | <1KB | **必须按账号隔离**，并保留"回退读旧全局键 `sxg:clock`"的兼容逻辑一次 |
| `sxg:factory:lines` | 行表，`MAX_LINES=500` | 约 100–300KB | 单键最大；**距 1MB 有余量**，但需监控 |
| `sxg:factory:tasks/batches/logs/ingested/sequence` | 生产端 | KB 级 | `ingested` 是幂等去重索引，不可省 |
| `sxg:demand:history/stockout/listing/expired` | 需求域 | KB 级 | — |
| `sxg:forecast:records` | 预测记录 | KB 级 | 建议加保留条数上限 |
| `sxg:sale:batches` | 种子在售批次 | KB 级 | 与生产端批次**分域存放**（现有纪律，勿合并） |
| `sxg:preorders:<uid>` | 预定 | KB 级 | — |
| `sxg:ui` / `sxg:pending-redirect` | UI 记忆位 / 回跳 | <1KB | 小程序无 hash 路由，`pendingRedirect` 语义改为"登录后跳转路径" |

### 6.2 存储门面改造（`api/storage.js`）

现有 `Store` 契约（`get/set/remove/has/keys/clearNamespace/raw/useMemoryOnly`）保持不变，只替换内部驱动：

```
驱动 1（小程序）：wx.setStorageSync / getStorageSync / removeStorageSync / getStorageInfoSync
驱动 2（降级）：内存 Map（try/catch 捕获超限或 API 异常时切换，语义同现有 degraded）
```

要点：
1. **`get` 的 JSON 容错必须保留**：小程序 `getStorageSync` 返回的是"已反序列化对象"还是"原始字符串"取决于写入方式；本项目一直写对象，读回即对象，**不要二次 `JSON.parse`**（这是最容易踩的坑，标**推断**，需实机验证）。
2. **命名空间清空**：小程序无"按前缀删除"，`clearNamespace()` 需先 `getStorageInfoSync().keys` 再逐个 `removeStorageSync`（不能用 `clearStorageSync`，会误删非本项目键）。
3. **写失败语义**：`setStorageSync` 超限会**抛异常**，包 `try/catch` 后转内存并返回 `false`，与现有 `set()` 返回值语义一致。
4. **不在启动时批量同步读**：官方明确"启动过程中过多的同步读写存储，会显著影响启动耗时" → `bootstrap()` 改为**按需读**，只读 `sxg:meta` 判断是否种子化。

### 6.3 无 `sessionStorage` 的补偿

| 原行为 | 小程序方案 |
|---|---|
| 勾选"记住我" → 持久 30 天 | `wx.setStorageSync('sxg:session', {...expiresAt})`，启动时校验 `expiresAt` |
| 未勾选 → 会话级 2 小时 | 仍写 storage，但 `expiresAt = now + 2h`，且**冷启动时若 `remember=false` 且已过 2h 即清除**；另外可在 `app.onHide` 记录时间，`onShow` 超时则清 |

**注意**：小程序"后台 5 秒挂起、30 分钟销毁"意味着进程级内存不可靠，所以**不能**把 `remember=false` 的会话只放内存（一挂起就丢，体验很差）。折中即为上表。

### 6.4 容量策略（10MB 总量 / 1MB 单键）

1. **水位监控**：用 `wx.getStorageInfoSync()` 的 `currentSize / limitSize`（单位 KB），在 `profile` 页或调试页显示"已用 x / 10240 KB"。
2. **保留窗口**：`sxg:events:*` 已有 500 条上限；建议新增 `sxg:forecast:records` 与 `sxg:plan-logs` 的保留条数上限（如 200 条），策略与 `production.js` 的 `MAX_LINES` 一致。
3. **单键上限防护**：`sxg:factory:lines` 是唯一可能逼近 1MB 的键。写入前用 `JSON.stringify(...).length` 做估算，超阈值（如 800KB）先裁剪再写 —— 但注意**这是字节不是字符**，中文 JSON 在 UTF-16 下 1 字符≈2 字节，实际按字节判断需实测（标**推断**）。
4. **数据非绝对持久**：官方明写"或因存储空间原因被系统清理"。因此**订单等关键数据不能只存本地** —— 体验/演示可接受，正式商用必须有后端（与 §四阶段 C 一致）。

### 6.5 迁移注意点清单

- [ ] **不复制浏览器数据**：小程序无法读取浏览器 `localStorage`，首启必须走 `bootstrap()` 种子化（18 商品 / 6 分类 / 2 演示账号 / 14 天事件种子），复用现有种子逻辑。
- [ ] **`SCHEMA_VERSION` 一致**：保持 `=1`，`bootstrap()` 的"缺目录只补目录、不动用户数据"策略照搬。
- [ ] **金额仍为整数分**：`core/money.js` 原样复用，`formatCents` 只用于展示（RUL-05 不破）。
- [ ] **时间仍为毫秒时间戳**：不因小程序 API 返回 `Date` 而混用。
- [ ] **`passwordHash` 不下发**：`toPublicUser()` 过滤逻辑（绝不含 `passwordHash`/密保答案）必须保留。
- [ ] **演示账号口令**：`13800138000 / Sxg12345` 这类种子凭据**不应进入正式版**（体验版可留，上架前移除或改由构建开关控制）。

---

## 七、上传体验版的步骤清单（逐步可执行）

### 第 0 步：需要用户提供/确认的东西（**卡点都在这里**）

| # | 需要什么 | 谁来做 | 说明 |
|---|---|---|---|
| 0.1 | **小程序 AppID** | 用户 | 注册于 <https://mp.weixin.qq.com>；需邮箱激活 + 主体信息登记。**注意：主体一经确认不可变更**（官方原文"确认主体信息不可变更"） |
| 0.2 | **主体类型决策** | 用户 | 个人主体：能上传体验版、能备案、能做工具类；**不能交易、不能 web-view**。企业/个体工商户：需营业执照 + 300 元认证费（可选对公打款验证，10 天内完成） |
| 0.3 | **小程序名称/头像/简介** | 用户 | 未认证主体也可先填；认证主体的名称规则更严 |
| 0.4 | **服务类目** | 用户 | 决定能做什么。**个人主体无电商类目**（§2.9）；若走企业主体，"商家自营-食品/生鲜"类目通常需要《食品经营许可证》等资质 |
| 0.5 | **管理员微信** | 用户 | 扫码登录后台、扫码预览/体验 |
| 0.6 | **开发者权限成员** | 用户（管理员操作） | 后台「成员管理」添加；**只有"开发者"权限才能用开发者工具上传** |
| 0.7 | **体验成员名单** | 用户 | 后台「成员管理 → 体验成员」；个人主体上限 15 人 |
| 0.8 | 微信开发者工具 | 本机 | <https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html>（**未查到**该页当前版本号，不引用具体版本） |
| 0.9 | 备案状态 | 用户 | **体验版可先跑；上架前必须完成备案**（§2.9）。备案需主体证件、负责人信息、人脸核验、工信部短信核验（24 小时内） |

### 第 1 步：工程准备

1. 新建小程序工程目录（建议 `产品/定期购/工程/miniprogram/`），`project.config.json` 填 **AppID**（不可用测试号上传）。
2. `app.json` 写 `pages`（主包放 tabBar 五页 + 登录/引导/404）与 `subPackages`（交易分包、定期购分包、生产端分包）。
3. 把 `core/*`（除 `dom.js`）复制到 `miniprogram/utils/`，逐个确认无 `window/document` 引用。
4. 关闭"不校验请求域名"无意义（本项目不用网络），但**保留默认设置**即可。

### 第 2 步：本地自测（真机预览，不占上传次数）

1. 开发者工具「编译」→ 检查 Console 无报错、无 `undefined is not a function`（常见于 `dom.js` 残留）。
2. 点「预览」→ 生成二维码 → **用开发者本人微信扫码**在手机上真跑（官方：预览二维码用当前小程序开发者的微信扫码）。
3. 逐项对照 §五 P0 清单验 13 项；重点验：Modal 关闭、抽屉滚动锁、倒计时刷新不重置、tabBar 切换不丢状态。

### 第 3 步：上传代码

1. 工具右上「上传」→ 填**版本号**（建议 `0.1.0`）与**项目备注**（如 `体验版-浏览与账号链路`）。
2. 上传成功 → 登录 <https://mp.weixin.qq.com> → 「版本管理」→「开发版本」→ 找到该版本。

### 第 4 步：设为体验版

1. 在「开发版本」列表该版本右侧点「**选为体验版**」（文档表述为"可以选择某个开发版本作为体验版"）。
2. 生成**体验版二维码**；把二维码给 §0.7 的体验成员，**且这些微信必须已被加为体验成员**，否则扫码打不开（官方：体验成员"可使用体验版小程序"）。
3. 体验版**不需要提交审核**。审核只属于"提交审核 → 发布"这支流程。

### 第 5 步：后续（本次不做，但要写进计划）

1. 想上架时：补**小程序备案** → 补类目与资质 → 「提交审核」（需配置功能页面 ≤5 组、必要时提供测试账号）→ 审核通过 → 管理员点「发布」（全量或分阶段）。
2. 交易能力：升级企业/个体工商户主体 → 微信认证 → 商家自营类目 → 申请微信支付 → 引入后端。

---

## 八、风险与不确定

### 8.1 官方文档明确（可直接作为决策依据）

| # | 事实 | URL |
|---|---|---|
| R1 | `web-view` **个人类型小程序暂不支持使用** | <https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html> |
| R2 | 内嵌网页能力**不开放给个人类型账号**；业务域名需 https + ICP 备案 + 校验文件 | <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html> |
| R3 | 逻辑层无法使用 DOM/BOM；jQuery/Zepto 不可用 | <https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/> |
| R4 | WXSS **属性选择器 `[...]` 不生效**、不支持带参数伪类/伪元素 | <https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxss.html> |
| R5 | 单 key **1MB**、总量 **10MB**；storage 不应用于运行时状态管理；数据可能被系统清理 | <https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorageSync.html> |
| R6 | 分包总量 **30M**、单包/主包 **2M**；tabBar 页必须在主包 | <https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages.html> |
| R7 | 体验版取自开发版本；上传需"开发者"权限；体验成员才能打开体验版 | <https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/release.html> |
| R8 | 个人主体**不能微信认证**→**不能申请微信支付**；已认证才可申请支付 | <https://developers.weixin.qq.com/miniprogram/introduction/> |
| R9 | 个人主体类目表**无电商/商家自营**；仅工具/生活服务/教育信息展示等 | <https://developers.weixin.qq.com/miniprogram/product/material/> |
| R10 | 个人主体虚拟支付仅限"工具"类目 + 虚拟道具 + **月 10 万限额** + 需服务端 | <https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person.html> |
| R11 | 未上架小程序须**完成备案才可上架**（2023-09-01 起） | <https://developers.weixin.qq.com/minigame/product/record/record_guidelines.html> |
| R12 | 后台 5 秒挂起、30 分钟销毁；页面状态不保留 | <https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/operating-mechanism.html> |
| R13 | 个人主体成员上限 15 项目成员 / 15 体验成员 | <https://developers.weixin.qq.com/miniprogram/introduction/> |

### 8.2 推断（需实机/实操验证，不得当结论用）

| # | 推断 | 为什么标推断 | 验证方式 |
|---|---|---|---|
| I1 | 不使用 `wx.request` 时"无任何影响" | 官方未正面声明"可以完全离线"，只是没有任何条款要求必须有后端 | 飞行模式下跑通 P0 全链路 |
| I2 | `getStorageSync` 读回已反序列化对象，**不应二次 `JSON.parse`** | 取决于写入方式，官方该页未明说读回类型 | 写 `{a:1}` 后直接 `typeof` / 取字段；再写字符串对比 |
| I3 | 中文 JSON 的"1MB"是按字节算，实际可存字符数约为一半 | 文档只说"最大数据长度 1MB"，未定义编码口径 | 逐步写大字符串直到抛异常，记录阈值 |
| I4 | `database` 语义：`getStorageInfoSync().currentSize` 单位为 KB | 该 API 页未在本次抓取范围内逐字核对 | 读一次与已知写入量对比 |
| I5 | 小程序无 `prefers-reduced-motion` 对应能力 | 文档无此 API；但可能通过系统设置间接获得 | 真机开关"减弱动态效果"观察 |
| I6 | 工作量 47–70 人日 | 纯经验估算，无任何官方或项目内基线 | 做完 W1–W3 后用实际速率回推 |
| I7 | 2M 主包对"纯 JS/无图片"项目不构成瓶颈 | 项目用 emoji/SVG，但工具会计算所有资源 | 开发者工具「详情 → 本地代码」看主包体积 |

### 8.3 已知的官方文档自相矛盾（必须记录，勿当结论）

- **业务域名数量上限**：`web-view` 组件页写"**最多可以添加 200 个**业务域名"，而「业务域名」文档「限制说明」写"每个小程序账号支持配置最多 **300** 个域名"。**两处不一致，本次不采用任一具体数字**，仅确认"有上限"。

### 8.4 真正的风险（按杀伤力排序）

1. **主体选错 = 推倒重来**：官方明写"确认主体信息不可变更"。若先注册个人主体，未来要商业化必须**重新注册并迁移**（用户 openid 体系也会变）。**建议：先决定主体，再注册。**
2. **类目选错 = 审核驳回**：类目须与实际功能一致；个人主体根本没有电商类目 → 若体验版里出现"下单/支付"痕迹，**审核阶段大概率被拒**（体验版不过审无影响，但不能上架）。**建议：体验版就按"工具/信息展示"口径呈现，把交易链路放在"演示数据"叙事里，并明确告知验收方这是未上架的内部版本。**
3. **数据只剩本地 = 不可恢复**：storage 可能被系统清理，用户换机/清缓存即丢。现在是演示可接受；一旦有真实用户下单就是**数据事故**。**建议：正式商用前必须上后端，与 §四阶段 C 一起做。**
4. **表现层重写被低估**：`Modal/Field/FilterPanel` 三个组件在小程序里**没有等价物**（焦点陷阱、Esc、滚动锁、`activeElement` 全部要重新设计）。这是 W4 中最容易超支的部分。
5. **e2e 全部作废**：46 个浏览器场景无法复用，`miniprogram-automator` 的写法与 Playwright/Puppeteer 差异大，W8 容易被漏排。
6. **演示凭据泄漏**：种子账号口令、`passwordHash` 逻辑（`simpleHash` 非加密）**不能进正式版**。

---

## 附录：证据索引

- 框架总览：<https://developers.weixin.qq.com/miniprogram/dev/framework/>
- 小程序简介（线程/无 DOM）：<https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/>
- 运行机制（挂起/销毁）：<https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/operating-mechanism.html>
- WXML：<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/>
- 事件系统：<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/event.html>
- WXSS：<https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxss.html>
- 数据缓存：<https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorageSync.html>
- 网络能力：<https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html>
- 业务域名：<https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html>
- web-view 组件：<https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html>
- 分包加载：<https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages.html>
- 使用分包（配置字段）：<https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html>
- 协同工作与发布（版本/权限）：<https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/release.html>
- 注册/认证/类目入口：<https://developers.weixin.qq.com/miniprogram/introduction/>
- 服务类目（个人主体表）：<https://developers.weixin.qq.com/miniprogram/product/material/>
- 小程序备案指引：<https://developers.weixin.qq.com/minigame/product/record/record_guidelines.html>
- 虚拟支付（个人）：<https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person.html>

**项目内依据**：`docs/02-architecture.md`（路由表 13 条 / 17 页面文件 / 21 组件 / 存储键 §5）、`docs/11-apk-plan.md`（迁移先例）、源码 `src/js/{core,api,pages,components,styles}`。

---

## 九、用户裁定（2026-12-12，本方案的实施依据）

| 决策项 | 裁定 | 影响 |
|---|---|---|
| **主体** | **个人主体（演示版）** | 不能收款、不能用 `web-view` / 业务域名。但本项目**本来就是纯前端 + 模拟支付**，演示不受影响。**代价**：日后若要真交易，必须**重新注册企业/个体工商户主体**的小程序（官方规定主体不可变更） |
| **范围** | **最小可跑体验版**：登录 / 商品列表 / 商详 / 购物车 / 订单 / 定期购 | 生产端、商品管理、批次证明**本期不做**（留在网页/ exe 端） |
| **技术路线** | **原生重写**（WXML / WXSS / JS + `wx.setStorageSync`） | `core/*` 除 `dom.js` 外可原样复用；页面与样式需重写 |
| **目标** | 先在**微信开发者工具**跑通登录页，再逐页推进 | 体验版**不需审核**（审核只属上架），但**上架前必须备案** |

### 9.1 由裁定推出的实施纪律

1. **WXSS 不支持属性选择器 `[data-*]`** → 样式改用类名，不能沿用网页版 `data-role` 思路。
2. **不能用 `wx.request`**（个人主体无业务域名）→ 数据全走 `wx.setStorageSync`，与现有零后端架构天然契合。
3. **不能接真实支付** → 下单/结算保持模拟（与网页版一致）。
4. **46 个浏览器 e2e 场景全部作废** → 小程序侧需要**独立的验证手段**（待定：开发者工具自动化 / 纯逻辑单测）。
