# 39 · 上后端三条路线对比评估

> 文档编号：39｜版本：v1.0｜日期：2026-12-13｜作者：调研子代理 backend-scout
> 任务来源：Lead 派发。用户已确认三个痛点（图片跨设备 / 账号统一 / 两端数据不通），并新增两条方向性要求：
> ① 体验版先零成本，最多到「微信云开发」量级，不推荐自建服务器 + 运维（除非能证明更省）；
> ② 必须保留微信小程序，但功能尽量精简，优先调用微信原生能力；
> ③ 参考 PT 种子的 P2P 分散式储存思路做可行性判断。
> 口径：每条判断尽量附官方文档或仓库证据；价格、政策、资质以官方页面为准，不确定处标「需自行核实」。本文不构成法律或税务意见。
> 本地证据路径说明：正文与 §10.7 中的本地路径均相对 `产品/定期购/`（例如 `工程/server.mjs`、`小程序/api/wx-auth.js`）。

---

## 一、结论速览

### 1.1 一张表

| 维度 | A · 微信云开发（CloudBase） | B · 自建轻后端 | C · 只做导出/导入 |
|---|---|---|---|
| 图片跨设备 | **完全解决**：云存储 + CDN，两端都能取 | **完全解决**：对象存储/服务器磁盘 | **部分解决**：手动导出/转发/相册，不能自动同步 |
| 账号统一 | **部分解决**（当前个人主体）；升级个体工商户/企业并认证后 **完全解决** | 同 A：后端能合并数据，但合并不了「个人主体缺的资质」 | **不能解决**：只能拷数据，不能统一登录 |
| 两端数据通 | **大部分解决**：云数据库为单一数据源；网页端需接 HTTP 云函数/Web SDK | **完全解决**：自己控库，但工作量和运维最大 | **部分解决**：整包快照导入导出，会过期、会冲突 |
| 钱（小规模） | 免费窗口（官方「新用户 6 个月」/活动至 **2026-12-31**，以控制台为准）**0 元**；之后 **19.9 元/月起**；按 5GB 图片估算约 **29 元/月** | 约 **53–108 元/月（估算）**（服务器 + 域名）+ 运维；云托管最低约 **21 元/月起**（按官方单价测算，不含 DB/存储） | **0 元** |
| 改动量 | 中：小程序 8–12 个文件；网页端 4–8 个文件 | 大：两端 + 服务端 + DB + 存储 + 部署 | 小：两端各 2–3 个文件 |
| 运维 | 几乎为 0（配额/账单/安全规则/发布） | 要人：补丁、备份、监控、证书、域名、备案 | 0（用户手动） |
| 资质门槛 | 个人可开通云开发；但支付/手机号/unionid/卖货类目要非个人 | 同 A，另加域名 ICP 备案 | 无 |
| 关键限制 | 个人主体类目不能卖货；unionid/手机号/支付不可用；免费环境 2GB 容量 | 小程序域名白名单 + 备案；个人主体同样不能支付 | 手动、易丢、无实时同步、图片重关联麻烦 |
| 推荐度 | **首选（体验版阶段）** | **暂不推荐** | **零预算兜底 + 迁移保险** |

### 1.2 明确推荐

**推荐：A（微信云开发）+ C（导出/导入兜底）。**

理由：

1. **只有 A 能在「体验版免费窗口」内同时解决图片和数据**：小程序端 `wx.cloud.*` 走微信私有链路，不需要域名白名单；云存储自带 CDN；云数据库是两端共同数据源；小程序侧不引入 npm，不破坏「零依赖、无构建」。注意官方同时写「新用户 6 个月体验」与「免费环境活动截止 2026-12-31」；以控制台到期时间为准，保守按 2026-12-31 提醒，之后按 19.9 元/月兜底，仍属「云开发量级」。
2. **C 是零成本保险和迁移工具**：在 A 上线前，先做导出/导入，既能让用户自己备份，也能作为迁云时的数据通道；不依赖任何服务器。
3. **B 在这个规模下不更省**：按最低配估算，服务器 + 域名约 53–108 元/月，还要人值守、备份、监控、备案；云托管虽然免域名白名单，但最低常驻成本也与云开发基础套餐同量级或更高。**B 的唯一合理触发条件是：将来离开微信生态、需要完全自有数据/接口，或有其他客户端。**
4. **不要指望「上后端」自动解决账号统一**：个人主体不能微信认证 → 手机号快速验证、微信支付、开放平台 unionid 全部不可用；后端只能做「手机号 + 密码」的绑定表，做不了可信的微信手机号验证。详见 §2.2、§4.2。

### 1.3 一句话回答（用户要求的四档结论）

**如果只能零成本或云开发：**

- **图片跨设备**：云开发 = **完全解决**；纯零成本 C = **部分解决**。
- **账号统一**：云开发 = **部分解决**（个人主体；只有升级个体工商户/企业并认证后才可能完全解决）；纯零成本 C = **不能解决**。
- **两端数据通**：云开发 = **大部分解决**；纯零成本 C = **部分解决**。

---

## 二、三个痛点逐条分析

### 2.1 图片跨设备

| 路线 | 判定 | 理由 | 证据 |
|---|---|---|---|
| A 云开发 | **完全解决** | 小程序 `wx.chooseMedia` 拿临时路径 → `wx.cloud.uploadFile` 上传云存储 → 得到 `fileID`；另一端用 `wx.cloud.downloadFile` 或 CDN 链接取图。图片不再依赖 `USER_DATA_PATH`，换设备/清缓存可重新拉取。 | [云存储 API](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/storage/api.html)、[云开发计费（容量/CDN）](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price) |
| B 自建 | **完全解决** | 对象存储（COS/OSS）或服务器磁盘 + 后端上传接口；网页端和小程序端都走同一后端。 | 通用工程判断；对象存储计费以云厂商为准 |
| C 导出/导入 | **部分解决** | 图片可以手动搬：小程序 `wx.saveImageToPhotosAlbum` 存相册、`wx.shareFileMessage` 发到聊天/文件传输助手；网页端下载 dataURL/文件。但没有自动同步，重装后要人工回填，且文件名/归属要自己约定。 | [保存到相册](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.saveImageToPhotosAlbum.html)、[转发文件到聊天](https://developers.weixin.qq.com/miniprogram/dev/api/share/wx.shareFileMessage.html) |

**现状证据（为什么现在不行）：**

- 小程序图片存本地：`小程序/utils/image-store.js:1-21` 明确「选图 → 压缩 → 存本机 USER_DATA_PATH → 商品记录存本地路径」，并有 **10MB 预算**、提示「换设备或清除数据后不可见」。
- 小程序本地文件上限：本地缓存文件 + 本地用户文件合计 **200MB**，且「只有在代码包被清理时才会被清理」——用户删除小程序/清缓存就没了。[文件系统](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/file-system.html)
- 网页端图片：`工程/src/js/pages/publish-idle.js:6` 注明「本地压缩后存 dataURL」；`工程/docs/15-batch-cert-design.md:5` 写明 localStorage 约 **5MB**。5MB 里还要放商品/订单/用户，图片几乎不可能长期全量放在 localStorage。按 base64 约 1.37 倍膨胀估算，5MB 配额最多约 **3.65MB** 原始二进制（本次测算）。

**A 的容量注意：**

- 云开发基础套餐「容量 2GB」包含**存储容量 + 数据库容量**，免费环境与基础套餐同配额且**不支持额外加购**；用户估的图片总量 <5GB，会超出 2GB 约 3GB。[云开发计费](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price)
- 付费后可按量：容量 0.1 元/GB/日；3GB 超出约 **9 元/月**；CDN 流量 0.21 元/GB，5GB 套餐外用 2GB 约 **0.42 元/月**。合计约 **29.32 元/月**（本次测算，基础套餐 19.9 元）。
- 免费阶段的正解：继续压缩（现有 quality 70 可以保留）+ 限制每单图片数 + 清理过期图片，把总量压在 2GB 内；或者只把「封面/首图」上云，原图留在本机（折中，但换设备仍丢原图）。

### 2.2 账号统一（重点：openid / unionid / 手机号）

#### 2.2.1 现在两套账号是什么

- 网页端：手机号 + 密码，用户表在 `localStorage`（`sxg:users`，见 `工程/src/js/core/constants.js:148`），纯前端 mock。
- 小程序：**不是 openid**。`小程序/api/wx-auth.js:1-12` 写明：`wx.login()` 只用于确认在微信环境，然后本地生成随机标识 `sxg:wxid` → `userId = 'wx-<localId>'`；没有服务端 `code2Session`，也不上传任何信息。
- 两端没有同步通道：`工程/docs/36-end-division.md:17`「没有任何同步通道」；`工程/docs/32-milestone-status.md:72-76` 把「两端数据不同步」列为架构限制。

#### 2.2.2 `wx.login` → openid 能不能做？

**能，而且小程序云开发可以免 AppSecret。**

- `wx.login` 返回临时 `code`（5 分钟有效），需在**服务端**调 `code2Session` 换 `openid` / `unionid` / `session_key`；**不能在小程序前端调**。[wx.login](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html)、[code2Session](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session)
- 在云开发里更简单：小程序调云函数，云函数里 `cloud.getWXContext()` 直接拿 `OPENID`、`APPID`（满足条件时还有 `UNIONID`），不需要把 AppSecret 放进小程序。[Cloud.getWXContext](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/reference-sdk-api/utils/Cloud.getWXContext.html)
- 所以 Route A 的登录改造点很明确：把 `wx-auth.js#resolveIdentity()` 的「本地随机 id」换成云函数返回的 openid；上层 `{ user, session }` 结构可以不动（该文件第 11-12 行也预留了这个缝）。

#### 2.2.3 unionid 能不能做？——个人主体基本不能

- unionid 的前提是：小程序绑定到**同一个微信开放平台账号**；同一开放平台下，移动应用、网站应用、小程序、公众号等的 unionid 才一致。[UnionID 机制](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html)
- 绑定规则：开放平台账号需完成**开发者资质认证**；支持同主体/关联主体/异主体绑定（异主体最多 5 个）。[开放平台绑定应用账号](https://developers.weixin.qq.com/doc/oplatform/developers/product/open/bind.html)
- 但开放平台「开发者资质认证」**只支持非个人主体**（官方社区答复：「目前开发者资质认证只支持非个人主体」）。[官方社区答复](https://developers.weixin.qq.com/community/minihome/doc/000a88d88000285a5f6e44b5a5b000)
- 结论：**个人主体小程序拿不到 unionid**（除非绑定到别人的、已完成认证的开放平台账号，但那不是「你自己的统一账号」）。Route A/B 都一样；这不是后端能绕过的。

#### 2.2.4 手机号快速验证 `getPhoneNumber` 能不能做？——个人主体不能

- 官方明确：手机号快速验证「针对**非个人主体**，且完成了认证的小程序开放」；自 2023-08-28 起 **0.03 元/次**（有 1000 次体验额度）。[手机号快速验证组件](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html)
- 微信认证支持的主体类型是：个体工商户、企业、媒体、政府及事业单位、其他组织——**没有个人**。[微信小程序认证指引](https://developers.weixin.qq.com/miniprogram/product/renzheng.html)
- 所以个人主体：**不能用一键手机号绑定**；要做手机号验证只能走短信（云开发短信 50 元/1000 条，签名/模板需审核；个人主体能否申请短信签名需核实）或让用户手动输入手机号 + 密码（弱验证）。

#### 2.2.5 网页端能不能微信登录？

- 网页端要用「微信扫码登录」，需要开放平台的**网站应用**；开放平台开发者资质认证只支持非个人主体（同上）。所以**当前个人主体下，网页端只能继续手机号 + 密码**。
- 即使将来升级主体，网站应用还涉及域名、备案、审核；不是「接个 SDK」就完事。

#### 2.2.6 可行的合并方案（A/B 通用）

```text
小程序 wx.login
   → 云函数 getWXContext → openid
   → 首次：让用户输入手机号 + 密码（或将来短信验证）
   → 服务端写绑定表：openid ↔ accountId（accountId 以手机号为唯一键）

网页端 手机号 + 密码
   → 服务端校验 → 同一个 accountId
   → 两端看到同一份用户资料 / 订单 / 清单
```

要点：

1. **账号主键用手机号**，不要用 openid 当主键；openid 只是「小程序端的登录凭证」。
2. 绑定表放服务端（云数据库集合或自建 DB），不要放本地。
3. **个人主体阶段只能做「弱绑定」**：用户手动输入手机号+密码，没有微信侧的手机号验证；知道手机号+密码的人可以绑定。演示可接受，正式不可接受。
4. **升级到个体工商户/企业并认证后**：`getPhoneNumber` 可一键绑定（0.03 元/次）；绑定开放平台后可用 unionid；网页端可加网站应用扫码登录。此时才叫「完全解决」。

#### 2.2.7 三路线判定

| 路线 | 判定 | 说明 |
|---|---|---|
| A 云开发 | **部分解决（个人主体）/ 完全解决（个体户+认证后）** | openid 现在就能拿；合并靠手机号绑定表；unionid/一键手机号要资质 |
| B 自建 | **部分解决（个人主体）/ 完全解决（个体户+认证后）** | 服务端能做 code2Session，但资质问题一模一样，且多一套运维 |
| C 导出/导入 | **不能解决** | 可以导出用户表，但登录态、openid、密码校验都不跨端；不是「统一账号」 |

### 2.3 两端数据通

| 路线 | 判定 | 说明 |
|---|---|---|
| A 云开发 | **大部分解决** | 云数据库/云存储是单一数据源；小程序 `wx.cloud` 直连；网页端通过 HTTP 云函数或 CloudBase Web SDK 读写。需要做：离线缓存、冲突规则、订单只追加、图片 fileID 替换。 |
| B 自建 | **完全解决** | 自己控库，想怎么同步怎么同步；代价是服务端、DB、备份、监控、域名备案全要自己做。 |
| C 导出/导入 | **部分解决** | 整包快照导入导出；能「搬过去」，但不能实时，容易旧数据覆盖新数据；冲突要人工判断。 |

**A 的具体接法（两条，按是否愿意引入外部 JS 选）：**

1. **零依赖优先：网页端用 `fetch` 调云开发的 HTTP 云函数**。HTTP 云函数是原生 HTTP 服务，可自行设置 CORS 头；网页端不需要引入 SDK，保持「零依赖、无构建」。[HTTP 云函数](https://developers.weixin.qq.com/minigame/dev/wxcloud/HTTPCloudFunction.html)
2. **想省事：网页端用 CloudBase Web SDK**。但要注意：使用前必须配置**安全域名**（本地开发要把 `127.0.0.1` 加进去），否则 CORS 报错；SDK 是外部 JS，会打破「零依赖」的纯粹性（可以 vendor 到本地，但仍然多了一个大文件）。[CloudBase Web SDK 初始化](https://docs.cloudbase.net/api-reference/webv2/initialization)

**数据模型建议：**

- 集合：`accounts` / `products` / `orders` / `plans` / `idle` / `images` / `settings`。
- 每条记录：`_id`、`ownerId`、`updatedAt`、`version`、`deleted`（软删）。
- 订单：**只追加**，不允许跨端改历史；状态流转走云函数，带幂等键。
- 商品/计划/闲置：`updatedAt` + `version` 乐观锁；冲突时提示「另一端已修改」。
- 图片：`fileID` + `sha256` + `width/height`；展示用 CDN 临时链接或 `getTempFileURL`。
- 安全规则：商品「所有用户可读、仅管理端写」；订单「仅本人可读、云函数写」；用户「仅本人读写」。云开发数据库默认「仅创建者可读写」，共享数据必须改安全规则或走云函数。[数据库安全规则](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/guide/database/security-rules.html)

**离线与失败：**

- 网页端（exe）先读本地缓存，后台拉云；云不可用时至少能看、能排队写。
- 小程序端同理：本地 storage 当缓存，云当权威；写失败进 outbox，下次重试。
- 不要用「云挂了就白屏」的设计——那会把「单文件 exe 可离线」的现有优点弄丢。

---

## 三、成本明细

> 以下金额均为**官方页面公开单价 + 本次测算**；未含人力。价格会变，签约前以控制台账单为准。

### 3.1 钱

#### A · 微信云开发

| 项目 | 金额 | 依据 |
|---|---|---|
| 免费体验 | 新用户可免费体验一个与基础套餐同配额的环境，6 个月；2025-02-19 起每个无云环境的小程序账号可创建免费环境，**未发布上线阶段免续费**；发布上线后到期时间变为上线后第 15 天；活动截止 **2026-12-31**。两个口径以控制台实际到期时间为准 | [云开发计费](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price) |
| 基础套餐 | **19.9 元/月（连续包月活动价）**；刊例价 39 元/月；5 折长期有效，变化提前 3 个月通知 | 同上 |
| 基础配额 | 调用 20 万次；容量 2GB（存储+数据库）；云函数外网出流量 2GB；云函数资源 10 万 GBs；CDN 流量 5GB；CDN 回源 5GB；QPS 500 | 同上 |
| 超出 | 调用 0.5 元/万次；容量 0.1 元/GB/日；CDN 流量 0.21 元/GB；CDN 回源 0.15 元/GB；外网出流量 0.8 元/GB | 同上 |
| 5GB 图片估算 | 2GB 含在套餐内，超出 3GB ≈ 9 元/月；CDN 超出 2GB ≈ 0.42 元/月；合计约 **29.32 元/月** | 本次测算 |
| 调用量估算 | 40 DAU × 60 次/天 × 30 天 = 7.2 万次，低于 20 万次 | 本次测算 |

**关键提醒：** 免费环境「资源配额与基础套餐一致，**不支持资源额外加购**」。5GB 图片会超 2GB，免费阶段只能压缩/限量/清理，或者转付费。免费环境还有「一些功能使用限制」，官方未逐项列出，需在控制台核实。

#### B · 自建轻后端

| 方案 | 月成本量级 | 说明 |
|---|---|---|
| 轻量云服务器 + 域名 | **约 53–108 元/月（估算）**（服务器 50–100 元 + 域名 30–100 元/年折月 3–8 元；域名年费为常见量级估算） | 需自行核实云厂商报价；不含对象存储/备份/短信 |
| 微信云托管（托管容器） | 最低常驻 0.25 核/0.5GB ≈ **21.42 元/月**（CPU 0.055 元/核时、内存 0.032 元/GB时，按官方单价测算），**不含 MySQL/对象存储/流量**；首个环境有 3 个月免费额度 | [云托管计费](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloudrun/src/Billing/price.html) |
| 云开发 AnyService（把已有服务器接入小程序） | 服务器成本照旧，但**可 IP 直连、无需域名备案、小程序调用无需配域名白名单** | [AnyService](https://cloud.tencent.com/document/product/876/122892) |

**结论：** 以本项目规模，B 不比 A 省；云托管只是「少运维一点」，不是「零成本」。只有在「必须自有后端/离开微信生态」时才值得。

#### C · 导出/导入

**0 元**（只花人工时间）。没有服务器、域名、DB、证书。

### 3.2 改动量（工程估算，不是官方数字）

#### A · 云开发

**小程序（约 8–12 个文件）**

- `app.js`：`wx.cloud.init({ env })`。
- `utils/storage.js`：保留为本地缓存门面（键名不变），新增云同步层。
- `api/wx-auth.js`：`resolveIdentity()` 改为云函数返回 openid；保留 `{ user, session }` 返回结构。
- `utils/image-store.js`：选图/压缩后 `wx.cloud.uploadFile`，商品记录存 `fileID` 而不是本地路径。
- `api/account.js` / `pages/login`：绑定手机号流程（手动输入或将来 getPhoneNumber）。
- `pages/publish` / `pages/checkout` / `pages/orders` / `pages/plans` / `pages/templates`：读写改云。
- `project.config.json` / `app.json`：云开发配置、必要的权限声明。

**网页端（约 4–8 个文件）**

- 新增 `工程/src/js/api/cloud-sync.js`：`fetch` 调 HTTP 云函数 / 或 CloudBase Web SDK 封装。
- `工程/src/js/main.js`：bootstrap 时拉云、失败回退本地。
- `工程/src/js/api/mock-api.js` 或新增适配层：保留现有 `{ok,data,error}` 接口形态，内部切云。
- 设置/个人中心：新增「数据导出/导入」「同步状态」入口。
- 如需上传图片：新增 `uploadImage()`（base64 → HTTP 函数 → 云存储）。

**是否破坏零依赖/无构建？**

- 小程序：**不破坏**。`wx.cloud` 是基础库内置能力，不需要 npm。
- 网页端：**用 `fetch` 不破坏**；用 CloudBase Web SDK 会引入外部 JS（可 vendor 本地，但不再是「零第三方文件」）。构建步骤仍然不需要。

#### B · 自建

- 小程序：`wx.request`/`wx.uploadFile` + 登录 token；需要 HTTPS 域名 + ICP 备案 + 后台配置 request 合法域名（或用 AnyService/云托管规避）。
- 网页端：`fetch` + CORS + token；登录态、刷新 token、错误重试。
- 服务端：Node/Express（或 serverless）+ DB（SQLite/Postgres/MySQL）+ 对象存储 + 鉴权 + 迁移脚本 + 备份 + 监控；至少 1–3k 行，另加部署配置。
- 结论：工作量约 A 的 3–5 倍，且长期有人值守。

#### C · 导出/导入

- 网页端：2–3 个文件（导出 Blob、文件选择导入、合并校验、图片映射）。
- 小程序：2–3 个文件（写 JSON 文件、`wx.shareFileMessage`、`wx.chooseMessageFile` 读取、合并校验、图片转发/相册）。
- 不引入任何依赖，不需要构建。

### 3.3 运维

| 路线 | 日常运维 | 频率 |
|---|---|---|
| A | 看配额/账单、维护安全规则、发布版本、处理云函数报错、备份（云开发备份能力需核实） | 约 0.5 人时/周 |
| B | 系统补丁、TLS 证书、DB 备份/恢复演练、监控告警、域名/备案续期、故障 on-call | 约 2–5 人时/周 + 故障时 |
| C | 无系统运维；用户自己要记得导出/导入 | 0 |

---

## 四、关键限制

### 4.1 网页端是单文件 exe（Node SEA），能不能访问外部后端？

**能，而且不破坏单文件形态。** 但要分清「exe 本身」和「页面里的 JS」：

- exe = Node 运行时 + 内嵌静态资源；`工程/server.mjs` 在 `127.0.0.1:5173` 起一个本地 HTTP 服务，浏览器打开页面。[server.mjs:13-21](../server.mjs)、[Node SEA 文档](https://nodejs.org/api/single-executable-applications.html)
- 网络请求是**浏览器页面**发的，不是 Node 发的；Node SEA 不会限制页面访问外部 HTTPS。
- 页面源是 `http://127.0.0.1:5173`。调 HTTPS 后端没有 mixed content 问题（HTTP 页面调 HTTPS 是允许的；反过来才被拦）。[MDN Mixed content](https://developer.mozilla.org/zh-CN/docs/Web/Security/Mixed_content)
- 跨域需要后端返回正确的 CORS 头（`Access-Control-Allow-Origin: http://127.0.0.1:5173`，涉及凭证时还要 `Allow-Credentials` + 具体 Origin）。[MDN CORS](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/CORS)
- 当前 `工程/index.html` **没有 CSP**（已读 `index.html:1-35`）。如果以后加 CSP，必须把后端域名写进 `connect-src`，否则请求被浏览器拦。
- 离线可用性：exe 的页面资源是内嵌的，断网也能打开；但「云数据」不可用。设计上必须保留 localStorage 缓存 + 失败回退，否则会把现在的离线优点弄丢。
- 其他现实问题：公司代理/防火墙可能拦 443；杀毒软件对 SEA 的误报是已知项（README 已记录），与联网无关。
- 单文件打包：加 `fetch` 代码不需要新增文件；如果 vendor CloudBase Web SDK，会增大 exe 内嵌资源体积，但仍然可以是单文件。

**结论：** exe 不是障碍。真正的障碍是：CORS、离线回退、以及后端本身的可用性。

### 4.2 小程序主体是个人：能用云开发吗？有哪些资质限制？

**能用云开发。**《微信云开发功能服务条款》对「微信云开发功能用户」的定义包含「个人、法人或其他组织」。[云开发服务条款](https://developers.weixin.qq.com/miniprogram/product/service/cloudbase.html)

但个人主体有一串**连锁限制**，这是本文最容易被低估的部分：

| 能力 | 个人主体 | 依据 |
|---|---|---|
| 微信认证 | **不能**（认证主体类型没有个人） | [微信认证指引](https://developers.weixin.qq.com/miniprogram/product/renzheng.html) |
| 手机号快速验证 | **不能**（要求非个人 + 已认证） | [getPhoneNumber](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html) |
| 微信支付（普通商户） | **不能**（商户主体只支持个体工商户/企业/政府/事业单位/社会组织） | [微信支付 mchid 申请](https://pay.weixin.qq.com/doc/v3/merchant/4012071573) |
| 微信小店 | **不能**（官方：「暂不支持以个人身份开通微信小店，请持营业执照及相关材料开店」） | [微信小店开店材料](https://store.weixin.qq.com/chengzhang/webdoc/wiki/1960/ca1cdb4e687c21dc/growth_center_manual_for_store) |
| 开放平台 unionid | **不能**（开放平台开发者资质认证只支持非个人主体） | [官方社区答复](https://developers.weixin.qq.com/community/minihome/doc/000a88d88000285a5f6e44b5a5b000) |
| 视频号挂载小程序 | **不能**（要求小程序已认证、已备案、已上架、视频号已认证、同主体、DAU 条件） | [视频号挂载小程序组件](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/industry/channels/components.html) |
| 商家自营/电商平台类目 | **没有**（个人主体开放类目里没有商品销售类目） | [小程序服务类目](https://developers.weixin.qq.com/miniprogram/product/material/) |
| 小程序备案 | **可以**（个人身份证即可；管局审核 1–20 个工作日） | [小程序备案指引](https://developers.weixin.qq.com/miniprogram/product/record/) |
| 云开发 | **可以**（个人可开通；测试号不支持云开发） | [云开发服务条款](https://developers.weixin.qq.com/miniprogram/product/service/cloudbase.html) |

**最关键的结论：**

> **个人主体小程序可以「做工具/做展示/做演示」，但不能合规地「卖货 + 收款 + 统一微信账号」。** 个人主体开放的服务类目里没有「商家自营」「电商平台」「食品饮料」「百货」这类商品销售类目；即使后端做得再好，审核时也会因为类目/资质不符被驳回。这个问题不是技术问题，是主体问题。

**「现在就能做」vs「需要资质/审核」：**

| 现在就能做（个人主体） | 需要资质/审核 |
|---|---|
| 注册小程序、开发、体验版、云开发环境 | 微信认证（需个体工商户/企业等） |
| 云数据库/云存储/云函数 | 微信支付（需商户主体） |
| openid 登录、手机号+密码绑定（弱验证） | 一键手机号验证（需非个人+认证） |
| 小程序备案（个人身份证） | 商家自营/电商平台类目（需企业/个体户 + 资质） |
| 展示、搜索、工具、信息查询类功能 | 视频号挂载/内嵌非同主体视频（需认证/同主体等） |
| 导出/导入 | unionid（需开放平台认证） |

### 4.3 小程序网络请求的域名白名单，对三条路线分别意味着什么？

官方规则：小程序只能与**已配置的服务器域名**通信；`wx.request`/`uploadFile`/`downloadFile` 只支持 HTTPS，`connectSocket` 只支持 WSS；域名必须 **ICP 备案**；不能用 IP、localhost；端口配置有严格规则。[网络使用说明](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)

| 路线 | 小程序端 | 网页端 |
|---|---|---|
| A 云开发 | `wx.cloud.*` 走微信私有链路，**不需要配 request 合法域名**（官方社区答复：「小程序访问云开发无需使用域名」） | 浏览器无白名单；但 CloudBase Web SDK 要配**安全域名**，HTTP 云函数要配 CORS |
| B 自建 | 需要 HTTPS + ICP 备案域名 + 后台配置 request 合法域名；或改用云托管 `callContainer`（免域名）；或 CloudBase AnyService（IP 直连、免域名/白名单） | 浏览器无白名单；需要 CORS + HTTPS |
| C 导出/导入 | 不走网络，**不需要域名** | 不走网络 |

**注意：** 「免域名」不等于「免备案」。云开发/云托管是平台自带链路；自建服务器用 AnyService 可以 IP 直连，但服务器本身仍要合规，且长期还是建议有域名/证书。AnyService 的计费和接入限制需自行核实。[AnyService](https://cloud.tencent.com/document/product/876/122892)

### 4.4 真实支付需要什么资质？个人主体能不能用？

- **微信支付普通商户**：入驻支持主体类型为**个体工商户、企业、政府机关、事业单位、社会组织**；**没有个人**。[微信支付 mchid 与 appid 申请](https://pay.weixin.qq.com/doc/v3/merchant/4012071573)
- **微信小店**：官方明确「目前暂不支持以个人身份开通微信小店，请持营业执照及相关材料开店」。[微信小店开店材料](https://store.weixin.qq.com/chengzhang/webdoc/wiki/1960/ca1cdb4e687c21dc/growth_center_manual_for_store)
- **手机号快速验证**也要求非个人 + 认证；它和支付一样，是「认证」这条链上的能力。[getPhoneNumber](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html)
- **个人虚拟支付**是另一条链路（仅虚拟商品、需认证/备案、有月限额），不适用于农产品/日用品实物交易；其对个人主体是否开放需另行核实，**本文不作为可行路径**。此条以微信支付/小程序后台最新政策为准。

**要走真实支付，最短路径：**

1. 注册**个体工商户**（或企业）主体；具体办理以当地市场监管部门为准。
2. 小程序主体变更为个体工商户/企业（主体变更涉及公证/审核，成本与时间需核实）。
3. 微信认证（审核服务费以认证页面为准）。
4. 选「商家自营」等对应类目，上传资质（食品类还需《食品经营许可证》/预包装食品备案等，按类目要求）。
5. 申请微信支付商户号，绑定小程序 AppID。
6. 小程序备案、类目审核、版本审核。
7. 接支付回调、对账、退款、发货信息管理。

**现在能做的是：** 演示下单、货到付款/线下转账备注、订单状态演示；**不要**在 UI 上假装已接支付。

---

## 五、微信原生能力替代清单

> 目标：小程序功能尽量精简，能调用微信的就不要自建。下表按「能替代什么 / 可用性 / 资质要求」列。可用性分级：**现在能用** / **需申请审核** / **需资质认证** / **已调整** / **个人不可用**。

| # | 微信原生能力 | 替代什么 | 可用性 | 资质要求 | 官方文档 |
|---|---|---|---|---|---|
| 1 | `wx.login` + 云函数 `getWXContext` | 自建账号标识（openid） | **现在能用** | 无（云开发环境即可；测试号不支持云开发） | [wx.login](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html)、[getWXContext](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/reference-sdk-api/utils/Cloud.getWXContext.html) |
| 2 | UnionID（开放平台绑定） | 跨小程序/公众号/网站的统一账号 | **个人不可用**；非个人需开放平台认证 | 开放平台开发者资质认证（非个人主体） | [UnionID 机制](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html)、[绑定规则](https://developers.weixin.qq.com/doc/oplatform/developers/product/open/bind.html) |
| 3 | 手机号快速验证 `getPhoneNumber` | 手机号注册/绑定、免短信 | **个人不可用**；非个人需认证 | 非个人主体 + 微信认证；0.03 元/次（1000 次体验额度） | [手机号快速验证](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html) |
| 4 | 微信支付 | 收款、订单支付、对账 | **个人不可用** | 个体工商户/企业/政府/事业单位/社会组织 + 商户号 | [微信支付申请](https://pay.weixin.qq.com/doc/v3/merchant/4012071573) |
| 5 | 微信小店 | 商品展示、交易、支付、售后托管 | **个人不可用** | 营业执照（个体户/企业） | [微信小店开店材料](https://store.weixin.qq.com/chengzhang/webdoc/wiki/1960/ca1cdb4e687c21dc/growth_center_manual_for_store) |
| 6 | `wx.chooseAddress` | 收货地址簿 | **需申请审核**（仅地理位置强相关场景；2022-07-14 后需在 app.json 声明，提审会拦截未开通） | 小程序后台「接口设置」自助开通；场景不符会被拒 | [wx.chooseAddress](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/address/wx.chooseAddress.html) |
| 7 | `wx.chooseMedia` + 云存储 | 图片选择、压缩、持久化 | **现在能用**（本地持久化会清；跨设备要上云） | 无（云存储按量） | [wx.chooseMedia](https://developers.weixin.qq.com/miniprogram/dev/api/media/video/wx.chooseMedia.html)、[云存储](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/storage/api.html) |
| 8 | `wx.saveImageToPhotosAlbum` / `wx.shareFileMessage` / `wx.chooseMessageFile` | 图片/文件导出、聊天传输、导入 | **现在能用**（分享/选择需用户点击；相册需授权） | 相册授权 `scope.writePhotosAlbum` | [保存到相册](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.saveImageToPhotosAlbum.html)、[分享文件](https://developers.weixin.qq.com/miniprogram/dev/api/share/wx.shareFileMessage.html)、[选择聊天文件](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.chooseMessageFile.html) |
| 9 | 视频号跳转 `wx.openChannelsActivity` | 视频内容展示（不占小程序包体） | **现在能用**（官方：跳转打开视频号视频**无主体限制**） | 无（跳转） | [小程序打开视频号视频](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/channels-activity.html) |
| 10 | `channel-video` 内嵌视频号视频 | 在小程序内播放视频号内容 | **个人受限**：同主体/关联主体；2.31.1 起仅**非个人主体**可内嵌非同主体（feed-token） | 同主体/关联主体，或非个人 + feed-token | [channel-video](https://developers.weixin.qq.com/miniprogram/dev/component/channel-video.html) |
| 11 | `wx.openOfficialAccountArticle` | 公众号图文内容 | **现在能用**（基础库 3.4.8+；仅点击行为可调） | 无 | [打开公众号文章](https://developers.weixin.qq.com/miniprogram/dev/api/navigate/wx.openOfficialAccountArticle.html) |
| 12 | `web-view` | 内嵌 H5 | **个人不可用**（官方：个人类型小程序暂不支持） | 业务域名需 ICP 备案 + 校验文件 | [业务域名/web-view](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html) |
| 13 | `wx.getUserProfile` | 头像/昵称 | **已调整**：头像昵称规则已调整（官方公告口径为 2022-10-25 起返回匿名数据）；不要依赖它做账号 | 无（但不可用真实资料） | [wx.getUserProfile](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/user-info/wx.getUserProfile.html) |
| 14 | 订阅消息 | 到货提醒、计划提醒、订单通知 | **一次性订阅可用**；长期订阅仅少数行业（政务/医疗等，社区口径，需核实） | 模板需在公众平台配置/审核 | [订阅消息](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/subscribe-message.html) |
| 15 | 客服消息 | 客服入口、售后消息 | **现在能用**（button `open-type="contact"`；消息推到服务器/云函数/云托管） | 需配置消息接收 | [客服消息](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/customer-message/customer-message.html) |
| 16 | 视频号挂载小程序组件 | 视频号给小程序导流 | **个人不可用**（需小程序已认证、备案、上架、视频号已认证、同主体、DAU 条件） | 微信认证 + 同主体 + 备案 + 上架 | [视频号挂载小程序](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/industry/channels/components.html) |

**对「小程序精简」的直接建议：**

- 保留：首页/搜索、商品详情、下单（演示）、定期购计划、我的订单、图片上传、地址（若能开通 chooseAddress）、设置/导出。
- 调用微信：openid 登录、云存储图片、视频号跳转、公众号文章跳转、订阅消息、客服入口。
- 不做：小程序内 IM、复杂 B 端管理、生产端排产、批量报表、支付（资质未到之前）。
- B 端/生产端/批量导入/对账留在网页端（exe）；小程序只做 C 端高频轻功能。这样既保留小程序，又不把两套 UI 都拖成重型。

---

## 六、关于 P2P / 分散式存储的可行性判断

### 6.1 先纠正一个前提

小程序**不是完全没有 socket**：它有 `wx.createUDPSocket`（基础库 2.7.0+）和 `wx.createTCPSocket`（2.18.0+）。但官方网络规则是：**只允许与同局域网内的非本机 IP，或已配置的服务器域名通信**；UDP 通信规则相同，仅允许同一局域网下的非本机 IP。[局域网通信](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/mDNS.html)

也就是说：**能做「同一 WiFi 下的局域网直连」，不能做「互联网上任意 peer 的 P2P」**。这还没算 NAT 穿透、信令、做种者在线时长。

### 6.2 PT 种子那套为什么在小程序里不成立

PT/BitTorrent 的核心是：tracker/DHT 发现 peer → UDP/TCP 直连 → 长期做种。对应到小程序：

| PT 需要 | 小程序现实 | 结论 |
|---|---|---|
| DHT（UDP，任意公网 peer） | UDP 只允许同局域网/已配置域名 | 不成立 |
| Tracker/信令 | 需要一台公网服务器（又回到中心化） | 不成立（且要域名/备案） |
| 长期做种 | 小程序进后台 **5 秒**后 JS 线程被停止；很久不用会被销毁 | 不成立 |
| 大文件分片/校验/重试 | 可以做，但没有稳定 peer，成本高于收益 | 不划算 |
| 跨端互通 | 网页端可 WebRTC，小程序不能加入同一 swarm | 不成立 |

后台挂起证据：[小程序运行机制](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/operating-mechanism.html)（「目前是 5 秒」）。

### 6.3 网页端 P2P 单独看呢？

- 浏览器可以用 WebRTC DataChannel 做 P2P，但需要**信令服务器**（WebSocket/HTTPS）交换 SDP/ICE；NAT 不友好时还要 **STUN/TURN**，TURN 是持续带宽成本。信令服务器本身就是「中心节点」。[MDN WebRTC](https://developer.mozilla.org/zh-CN/docs/Web/API/WebRTC_API)
- 浏览器页面关闭/休眠后 peer 就没了；商品/订单要求「随时可读」，不能依赖某个 peer 在线。
- 网页端即使能 P2P，小程序也进不来；两端仍然不通。

### 6.4 它想解决的诉求，现实替代是什么

| 诉求 | 现实替代 | 评价 |
|---|---|---|
| 不依赖中心服务器也能同步 | **C 导出/导入 + 微信聊天传输** | 真·无服务器，但手动、会过期 |
| 少运维、低成本 | **A 云开发免费环境/基础套餐** | 中心化但零运维，最接近「无服务器体验」 |
| 跨设备图片 | **A 云存储** | 最稳；C 只能手动搬 |
| 自建但不想备案域名 | **B + 云开发 AnyService / 云托管 callContainer** | 可免域名/白名单，但服务器仍要自己运维 |
| 去中心化存储（IPFS 等） | 小程序无法直连；网页端也要 pinning 服务/网关，仍有中心依赖 | 不建议 |

### 6.5 结论

**PT 式 P2P 在小程序里不可行，不要把它设计成主方案。** 如果只是想要「不依赖自家服务器」，现实答案是：

- **体验版/小规模：A 云开发**（中心化，但零运维、免费额度够用）；
- **零预算/离线：C 导出/导入**（真无服务器，但手动）；
- **将来要自有后端：B + AnyService/云托管**（仍要服务器，只是省域名/白名单）。

「网页端 P2P + 小程序云中转」的混合方案技术上能画出来，但复杂度、失败模式、维护成本都高于直接上云开发，**不推荐**。

---

## 七、迁移路径（现有数据怎么迁上去）

### 7.1 现状数据在哪

| 数据 | 网页端 | 小程序端 | 备注 |
|---|---|---|---|
| 用户 | `sxg:users` | `sxg:users`（本地） | 小程序用户 id 是 `wx-<localId>`，不是 openid |
| 会话 | `sxg:session` | `sxg:sess:*` | 不应迁移，重新登录 |
| 商品 | `sxg:products` | `sxg:products` | 键名/结构两端一致（`工程/docs/31-miniprogram-migration-plan.md:317`） |
| 购物车 | `sxg:cart:<uid>` | `sxg:cart:<uid>` | 按用户 |
| 订单 | `sxg:orders:<uid>` | `sxg:orders:<uid>` | 金额整数分 |
| 定期购计划 | `sxg:plans:<uid>` | `sxg:plans:<uid>` | 按用户 |
| 地址 | `sxg:addresses:<uid>` | `sxg:addresses:<uid>` | 旧键 `sxg:receiver:<uid>` 保留 |
| 订单模板 | `sxg:order-templates:<uid>` | 同 | |
| 闲置/需求 | `sxg:demands` / `sxg:products`（闲置商品） | 同 | 图片是本地路径/dataURL |
| 图片 | dataURL（localStorage） | `USER_DATA_PATH` 文件 | **必须外部化** |
| 生产/批次 | `sxg:factory:batches` / `sxg:sale:batches` | 部分未使用 | 按需迁 |

### 7.2 迁移原则

1. **先备份，再迁移**：先做 C-lite 导出（JSON 文件），确认能导入回来，再动云。
2. **ID 不变**：商品/订单/计划的业务 id 原样保留，云端用同一个 `_id` 或 `legacyId`，方便回滚和对账。
3. **图片先上云，再迁记录**：本地路径/dataURL 在另一端无效，必须先转成云存储 `fileID`。
4. **幂等 upsert**：按 `_id`/`orderNo` 去重；重复导入不产生重复数据。
5. **订单只追加**：历史订单不改；状态迁移单独走状态机。
6. **双写/灰度**：先「本地为主、云为备」，再「云为主、本地缓存」，最后切云；随时可回滚到导出快照。

### 7.3 具体步骤

#### 第 0 步：加「导出/导入」能力（同时也是迁移工具）

网页端导出 JSON：

```json
{
  "schemaVersion": 1,
  "source": "web",
  "exportedAt": 1760000000000,
  "accounts": [],
  "products": [],
  "orders": [],
  "plans": [],
  "addresses": [],
  "templates": [],
  "demands": [],
  "images": []
}
```

- `accounts` 里**不要导出明文密码**；如果必须保留演示密码，导出 `passwordHash`（现有 mock 的哈希）并标注「仅演示」。
- `images` 里放 `{ "id": "...", "sha256": "...", "dataUrl": "..." }` 或先单独导出图片文件；JSON 里放大图会迅速超过 localStorage/文件可读性。
- 网页端用 `Blob` + `<a download>` 导出；导入用 `<input type="file">` + `FileReader`，先 dry-run 校验再写。

小程序端导出：

1. `JSON.stringify` 数据 → `FileSystemManager.writeFile` 写到 `wx.env.USER_DATA_PATH/backup-<timestamp>.json`。
2. `wx.shareFileMessage({ filePath })` 分享到「文件传输助手」/聊天（基础库 2.16.1+，仅点击触发）。[wx.shareFileMessage](https://developers.weixin.qq.com/miniprogram/dev/api/share/wx.shareFileMessage.html)
3. 导入：`wx.chooseMessageFile` 从聊天选文件 → `readFile` → `JSON.parse` → 校验 → 合并。[wx.chooseMessageFile](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.chooseMessageFile.html)
4. 图片：`wx.shareFileMessage` 逐张分享，或 `wx.saveImageToPhotosAlbum` 存相册；导入时 `wx.chooseMedia` 重新选，按文件名约定（如 `<productId>_<n>.jpg`）回填。[保存到相册](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.saveImageToPhotosAlbum.html)

#### 第 1 步：建云环境与集合

- 云开发控制台创建环境；集合：`accounts`、`products`、`orders`、`plans`、`addresses`、`templates`、`demands`、`images`、`settings`。
- 安全规则：商品公开读、管理端写；订单仅本人读、云函数写；用户仅本人读写。
- 云存储目录：`images/<accountId>/<sha256>.<ext>`。

#### 第 2 步：账号映射

- 网页端现有手机号账号：原样导入 `accounts`，`accountId = 'u-<phone>'` 或保持现有 id。
- 小程序本地 `wx-<localId>` 账号：**不能直接当正式账号**；导入时标 `pendingBind`，用户首次云登录后：
  1. 云函数拿 openid；
  2. 让用户输入手机号 + 密码（或将来 getPhoneNumber）；
  3. 绑定到已有 `accountId`；把该 `wx-<localId>` 名下的订单/计划/购物车迁到 `accountId`。
- 未绑定成功的本地账号保留只读，避免丢数据。

#### 第 3 步：图片外部化

- 网页端：把 `data:image/...;base64,...` 转 Blob → 通过 HTTP 云函数上传云存储（或 CloudBase Web SDK）→ 得到 `fileID`。
- 小程序端：`USER_DATA_PATH` 文件 → `wx.cloud.uploadFile` → `fileID`。
- 计算 `sha256` 去重；同一张图只存一份。
- 记录里把 `images: ["wxfile://..."]` 替换为 `images: [{ fileID, sha256, width, height }]`；页面渲染做兼容（本地路径/URL/fileID 三态）。

#### 第 4 步：按依赖顺序导入

```text
accounts → products → images → orders → plans → addresses → templates → demands
```

- `products` 先于 `orders`（订单行有商品快照，但关联需要）。
- `images` 先于引用它的商品/闲置。
- 订单按 `orderNo` 幂等；计划按 `_id` + `updatedAt` 幂等；地址按 `_id`。
- 冲突规则：订单不覆盖；计划/商品/地址 `updatedAt` 新者胜；删除用墓碑 `deleted: true`，不要物理删。

#### 第 5 步：双写与切流

1. 阶段 1：读本地，写本地 + 异步写云（失败记 outbox）。
2. 阶段 2：读云（失败回退本地），写云 + 写本地缓存。
3. 阶段 3：云为唯一权威；本地只做缓存。
- 每一步都保留「导出快照」；出问题 10 分钟内可回滚。

#### 第 6 步：验收

- 数量：商品数、订单数、计划数、地址数、图片数，迁移前后一致。
- 金额：订单合计（整数分）逐单比对；总金额一致。
- 抽样：随机 10 条订单 + 10 个商品 + 5 张图片，人工核对。
- 幂等：同一份 JSON 导入两次，数量不变。
- 回滚：删除云环境数据后，能从导出快照恢复。

### 7.4 迁移的坑（提前说）

| 坑 | 说明 | 对策 |
|---|---|---|
| 本地图片路径跨设备无效 | `wxfile://`/`http://tmp` 只在本机 | 先上云，记录存 fileID |
| dataURL 撑爆 localStorage | 5MB 配额，base64 膨胀 | 图片外置，JSON 只存引用 |
| 密码哈希不可跨端验证 | 现有 mock 哈希是演示级 | 迁移时要求重设密码，或保留演示标记 |
| 订单重复 | 多次导入/双写 | `orderNo` 唯一索引 + 幂等键 |
| 时间/时区 | `updatedAt` 混用秒/毫秒 | 统一毫秒；导入时校验 |
| 小程序本地账号无法对应 | `wx-<localId>` 不是 openid | 首次云登录绑定手机号后合并 |
| 云开发 2GB 容量 | 5GB 图片超限 | 压缩/限量/清理，或转付费 |

---

## 八、分阶段建议

> 原则：**先零成本、先能回滚、先解决「丢数据」再解决「实时」**。每一步都有验收标准，不通过不进入下一步。

### 第 1 步：C-lite 导出/导入（0 元，1–2 天）

**做什么：**

- 网页端：设置页加「导出全部数据」「导入数据」；导出 JSON（含 schemaVersion/时间/来源），导入前 dry-run 预览数量与冲突。
- 小程序端：设置页加「导出备份」→ 写文件 → `wx.shareFileMessage`；「从聊天导入」→ `wx.chooseMessageFile` → 校验 → 合并。
- 图片：先支持「逐张分享/保存相册」，导入时按文件名约定回填；暂不做自动匹配。
- 文档：一页「备份/恢复说明」，告诉用户什么时候导出、文件放哪。

**验收标准：**

1. 导出 → 清空本地 → 导入，商品/订单/计划/地址数量 100% 一致。
2. 订单总金额（整数分）逐单一致。
3. 10 张图片能导出并在另一端重新关联（按文件名）。
4. 同一份 JSON 导入两次，数据不重复。
5. 导入失败有明确错误提示，不破坏现有数据（先写临时区，校验通过再合并）。

**价值：** 立刻缓解「换设备/清缓存就没了」；也是后面迁云的工具和保险。

### 第 2 步：云开发免费环境 + 体验版（免费窗口内 0 元；之后 19.9 元/月起，1–2 周）

**做什么：**

- 开通云开发免费环境；小程序 `wx.cloud.init`。
- 小程序登录改 openid（云函数 `getWXContext`）；保留本地账号作为 `pendingBind`。
- 图片改 `wx.cloud.uploadFile`；商品/订单/计划读写云数据库（先只做「商品 + 图片 + 订单」三条链路）。
- 网页端先用 **HTTP 云函数 + fetch** 做只读同步（商品/订单列表），不做写入；保持零依赖。
- 体验版发布给 3 个演示账号；网页端 exe 仍可离线用本地数据。

**验收标准：**

1. 小程序 A 设备上传的图片，B 设备（另一微信）能看到（同一商品）。
2. 小程序下单后，网页端刷新能看到同一订单（只读同步即可）。
3. 网页端本地数据不被破坏；云不可用时网页端仍能打开并显示本地数据。
4. 免费窗口内云开发账单为 0；窗口结束后 ≤ 19.9 元/月（基础套餐，未计超量）；调用量/容量在配额内。
5. 无 CORS/域名/白名单报错（小程序 `wx.cloud` 不需要域名；网页端 HTTP 函数 CORS 正确）。

**价值：** 用 0 元验证「图片 + 数据」两条主线，不碰支付/资质。

### 第 3 步：两端双向同步 + 冲突规则（0 元，约 1 周）

**做什么：**

- 网页端写入（商品/订单/计划）也走云；本地缓存 + outbox。
- 冲突：`updatedAt` + `version` 乐观锁；订单只追加；删除墓碑。
- 图片：两端都走云存储；网页端上传走 HTTP 函数。
- 加「同步状态」UI：最后同步时间、失败重试、手动导出。

**验收标准：**

1. 同一账号在两端各改一次商品价格，后改的生效，先改的收到「已被另一端修改」提示。
2. 断网 5 分钟后恢复，离线写入自动重试成功，不重复下单。
3. 两端订单列表/金额一致；图片数量一致。
4. 云账单仍在约定上限内（免费窗口内为 0；窗口结束后基础套餐 19.9 元/月，按超量另计）。

### 第 4 步：资质升级（需审核，2–6 周，费用以官方为准）

**触发条件：** 需要真实收款 / 需要一键手机号 / 需要 unionid / 需要正式上架卖货。

**做什么：**

1. 注册个体工商户或企业；小程序主体变更（如需）。
2. 微信认证；选「商家自营」等类目 + 资质（食品类按类目要求）。
3. 小程序备案（个人也可先备案；主体变更后更新）。
4. 申请微信支付商户号，绑定 AppID；接支付回调/对账/退款。
5. 开放平台认证 + 绑定小程序 → unionid；网页端加网站应用扫码登录（如需要）。
6. 手机号快速验证（getPhoneNumber）替换手动绑定。

**验收标准：**

1. 微信认证通过；类目审核通过；备案号下发。
2. 支付 1 笔真实/沙箱订单，回调、对账、退款链路通。
3. 同一用户在小程序与网页端看到同一账号（unionid 或手机号绑定）。
4. getPhoneNumber 一键绑定成功，手机号与网页端账号一致。
5. 视频号/公众号内容跳转正常（如启用）。

### 第 5 步（可选）：B 自建后端的评估

**只在以下情况启动：**

- 要离开微信生态（H5/App/其他平台）；
- 需要完全自有数据/接口/合规要求；
- 云开发配额/成本/限制成为瓶颈；
- 有专人能做运维。

**否则不要做 B**：它不会让三个痛点更快解决，只会增加成本和故障面。

---

## 九、未核实项

> 以下为本文没有拿到官方明确口径、或需要控制台/审核实测的点。落地前逐项核实，不要当成承诺。

1. **云开发免费环境的「功能使用限制」具体清单**：官方只写「存在一些功能使用限制」，未逐项列出。需在控制台/工单确认（例如静态网站、HTTP 访问、备份是否受限）。
2. **免费环境政策在 2026-12-31 之后是否延续**：官方写明活动截止 2026-12-31，之后是否续期/改价未知。
3. **2GB「容量」是否包含备份、日志、CDN 缓存**：官方口径是「存储容量 + 数据库容量」，备份/日志是否另计需核实。
4. **个人主体小程序审核对「商品展示 + 下单」的实际尺度**：类目表里没有商家自营/电商平台，但审核是人工的；以实际提审结果为准。
5. **视频号个人主体的「同主体」判定**：官方说同主体/关联主体；个人主体不能微信认证，实际能否内嵌/挂载需真机 + 审核验证。跳转打开视频号视频官方明确「无主体限制」，这条可用。
6. **微信支付个体工商户的费率、结算周期、保证金**：本文未列；以商户平台/签约页面为准。
7. **微信认证审核服务费金额**：官方文档说明收费但未列具体金额；以认证页面为准。
8. **云托管实际月账单**：按量计费，取决于容器规格、常驻/缩容、DB、流量；本文只给最低常驻估算。
9. **云开发短信的签名/模板个人主体能否申请**：未核实；若不能，个人主体的手机号验证只能手动输入。
10. **小程序体验版是否需要备案**：本文推断「开发/体验阶段可先做，正式发布需备案」；以微信公众平台后台实际要求为准。
11. **第三方 BaaS（Supabase/Firebase/LeanCloud 等）在小程序中的可用性**：小程序要求 HTTPS + ICP 备案域名；境外域名通常无法直接配置，免费额度/合规也需逐项核实。本文未推荐。
12. **CloudBase Web SDK 的安全域名、匿名登录、免费额度细节**：官方文档给了配置要求，但未逐项验证本项目 exe 的 `127.0.0.1` 场景；需实测。
13. **AnyService 的计费、接入限制、稳定性**：腾讯云文档说明可 IP 直连/免域名，但未验证本项目；需核实。
14. **微信小店/视频号小店对个人的最新政策**：官方开店材料明确「暂不支持个人」；若政策变化，以最新页面为准。
15. **Node SEA 在目标 Windows 机器上的杀毒/代理兼容性**：README 已记录 SmartScreen/杀毒误报；联网还可能受企业代理影响，需现场验证。

---

## 十、来源一览

> 访问日期：2026-12-13。官方文档会更新，引用时以页面最新内容为准。

### 10.1 微信云开发 / 云托管

1. [微信云开发 · 计费说明](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/price)
2. [微信云开发 · 介绍](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/basis/getting-started.html)
3. [微信云开发功能服务条款](https://developers.weixin.qq.com/miniprogram/product/service/cloudbase.html)
4. [云开发数据库安全规则](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/guide/database/security-rules.html)
5. [云开发存储 API](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/storage/api.html)
6. [Cloud.getWXContext](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/reference-sdk-api/utils/Cloud.getWXContext.html)
7. [微信云托管 · 产品定价](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloudrun/src/Billing/price.html)
8. [微信云托管 · 常见问题（个人可用）](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloudrun/src/info/faq.html)
9. [HTTP 云函数](https://developers.weixin.qq.com/minigame/dev/wxcloud/HTTPCloudFunction.html)
10. [腾讯云 CloudBase AnyService](https://cloud.tencent.com/document/product/876/122892)
11. [CloudBase Web SDK 初始化](https://docs.cloudbase.net/api-reference/webv2/initialization)

### 10.2 账号 / 开放平台

12. [wx.login](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html)
13. [code2Session](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session)
14. [UnionID 机制](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html)
15. [开放平台绑定应用账号](https://developers.weixin.qq.com/doc/oplatform/developers/product/open/bind.html)
16. [开放平台开发者资质认证只支持非个人主体（官方社区）](https://developers.weixin.qq.com/community/minihome/doc/000a88d88000285a5f6e44b5a5b000)
17. [微信小程序认证指引](https://developers.weixin.qq.com/miniprogram/product/renzheng.html)
18. [手机号快速验证组件](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html)

### 10.3 支付 / 交易资质

19. [微信支付 mchid 与 appid 申请（主体类型）](https://pay.weixin.qq.com/doc/v3/merchant/4012071573)
20. [微信小店「开店」材料说明（不支持个人）](https://store.weixin.qq.com/chengzhang/webdoc/wiki/1960/ca1cdb4e687c21dc/growth_center_manual_for_store)

### 10.4 小程序能力

21. [小程序网络使用说明（域名白名单）](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)
22. [局域网通信（UDP/TCP 限制）](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/mDNS.html)
23. [小程序运行机制（后台 5 秒挂起）](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/operating-mechanism.html)
24. [文件系统（本地文件 200MB 上限）](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/file-system.html)
25. [wx.chooseMedia](https://developers.weixin.qq.com/miniprogram/dev/api/media/video/wx.chooseMedia.html)
26. [wx.chooseAddress](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/address/wx.chooseAddress.html)
27. [wx.getUserProfile（头像昵称规则已调整）](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/user-info/wx.getUserProfile.html)
28. [wx.shareFileMessage](https://developers.weixin.qq.com/miniprogram/dev/api/share/wx.shareFileMessage.html)
29. [wx.chooseMessageFile](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.chooseMessageFile.html)
30. [wx.saveImageToPhotosAlbum](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.saveImageToPhotosAlbum.html)
31. [订阅消息](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/subscribe-message.html)
32. [客服消息](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/customer-message/customer-message.html)
33. [小程序打开视频号视频](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/channels-activity.html)
34. [channel-video 组件](https://developers.weixin.qq.com/miniprogram/dev/component/channel-video.html)
35. [wx.openOfficialAccountArticle](https://developers.weixin.qq.com/miniprogram/dev/api/navigate/wx.openOfficialAccountArticle.html)
36. [业务域名 / web-view（个人类型不支持）](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html)
37. [视频号挂载小程序组件（认证/同主体条件）](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/industry/channels/components.html)
38. [wx.setStorage（1MB/key，10MB 总量）](https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorage.html)

### 10.5 类目 / 备案

39. [小程序开放的服务类目](https://developers.weixin.qq.com/miniprogram/product/material/)
40. [小程序备案操作指引](https://developers.weixin.qq.com/miniprogram/product/record/)
41. [快速创建个人小程序（未认证不影响发布）](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/product/Register_Mini_Programs/fastregisterpersonalmp.html)

### 10.6 Web / exe / 通用

42. [Node.js 单文件可执行应用（SEA）](https://nodejs.org/api/single-executable-applications.html)
43. [MDN CORS](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/CORS)
44. [MDN Mixed content](https://developer.mozilla.org/zh-CN/docs/Web/Security/Mixed_content)
45. [MDN WebRTC API](https://developer.mozilla.org/zh-CN/docs/Web/API/WebRTC_API)
46. [云开发无需域名（官方社区）](https://fuwu.weixin.qq.com/community/minihome/doc/00084c846ec2b8568303490a766800)

### 10.7 本项目仓库证据

| 证据 | 位置（相对 `产品/定期购/`） | 说明 |
|---|---|---|
| exe 是本地 HTTP 服务 + 浏览器打开 | `工程/server.mjs:13-21`、`工程/README.md` 启动章节 | 127.0.0.1:5173；不是 Electron/内嵌浏览器 |
| 网页端无 CSP | `工程/index.html:1-35` | 没有 `Content-Security-Policy` meta |
| 网页端 localStorage | `工程/src/js/api/storage.js`、`工程/src/js/core/constants.js:148-205` | 键前缀 `sxg:`；用户/购物车/订单/计划按 uid 分键 |
| 网页端图片 dataURL | `工程/src/js/pages/publish-idle.js:6` | 本地压缩后存 dataURL |
| 小程序图片本地存储 | `小程序/utils/image-store.js:1-21` | 10MB 预算；USER_DATA_PATH；换设备不可见 |
| 小程序登录是本地随机 id | `小程序/api/wx-auth.js:1-12` | 不是 openid；预留了换 code2Session 的缝 |
| 两端键名/结构一致 | `工程/docs/31-miniprogram-migration-plan.md:317` | 可直接做导出/导入 |
| 无同步通道 | `工程/docs/36-end-division.md:17`、`工程/docs/32-milestone-status.md:72-76` | 现状定性 |
| localStorage 约 5MB | `工程/docs/15-batch-cert-design.md:5` | 图片不能长期全放本地 |

---

**文档结束。**
