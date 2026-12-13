# 38 · 已知问题与遗留项台账

> 维护规则：**只记真实存在、当前不影响功能、但不修会有后患**的条目。
> 每条必须有：现象 / 证据 / 影响 / 为什么不现在修 / 建议修法。

---

## K-01 · 小程序 core 副本缺少常量字面量清理（CONST-LITERAL-01 未传播）

> **状态更新（2026-12-13 复核）**：✅ **已修复**。小程序 `core/domain.js:665` 已用 `BATCH_STATUS.done`；`plan-engine.js:90/93`、`plan.js:283/424` 已用 `CONDITION_MODE`。两端 `production.js` / `domain.js` / `plan-engine.js` / `plan.js` / `constants.js` 的 SHA256 已一致（仅 `forecast.js` 仍分叉，见 K-02）。下表为 2026-12-12 原始记录，保留备查。

| 项 | 内容 |
|---|---|
| **现象** | 网页端 `domain.js` / `plan-engine.js` / `plan.js` 已用 `BATCH_STATUS.done`、`CONDITION_MODE.any`；小程序 `core/` 的同名副本仍是字符串字面量 `'done'`、`'any'`。 |
| **证据** | `Compare-Object` 差异行：<br>· `domain.js`：web `if (item.status !== BATCH_STATUS.done)` vs mini `if (item.status !== 'done')`<br>· `plan-engine.js`：web `CONDITION_MODE.any` vs mini `'any'`<br>· `plan.js`：web `CONDITION_MODE.any` vs mini `'any'`，且 **mini 还有显示文案 `'任一' : '全部'`** |
| **影响** | **当前无功能影响**（小程序 981 条断言全过）。风险在于：若将来改 `CONDITION_MODE.any` 的**值**，小程序副本不会跟着变，会静默错判。 |
| **为什么不现在修** | ① `plan.js` 的差异里夹着**显示文案**（`'任一'`/`'全部'`），盲目拷贝会改变小程序 UI 文案；② web 的 `domain.js` 会 `import { BATCH_STATUS } from './production.js'`，而小程序并不使用 `production.js`，同步会引入新的依赖链；③ 夜间无人工复核，风险大于收益。 |
| **建议修法** | 由小程序实现者**逐行**把三个文件改为常量引用，保留各自文案；改完跑 981 条断言 + 编译。**不要整文件复制。** |

---

## K-02 · 小程序未使用的两个 core 模块存在分叉

> **状态更新（2026-12-13 复核）**：`production.js` 两端已一致（SHA256 相同）且**已被小程序引用**（`core/domain.js:26` `import { BATCH_STATUS } from './production.js'`）；仍分叉且未被引用的只剩 `forecast.js`。标题里的「两个」为 2026-12-12 原状。

| 项 | 内容 |
|---|---|
| **现象** | `core/forecast.js`、`core/production.js` 两端内容不同。 |
| **影响** | **无**。小程序全仓 import 扫描确认：这两个模块**未被任何小程序代码引用**。 |
| **建议** | 若将来小程序要做预测/生产，**先确认哪边是准的**再同步；否则保持现状。 |

---

## K-03 · e2e 未覆盖 `/templates` 与 `/addresses` 两个新页面

> **状态更新（2026-12-13 复核）**：e2e 现 **57 场景**（`tools/e2e-render.mjs` 场景清单实测）；`templates-list`、`addresses-list` / `addresses-set-default` / `addresses-delete-default`、`publish-idle-render`、`profile-support-modal` **均已覆盖**。网页端不存在 `/feedback` 页，反馈入口由小程序 `selfcheck-feedback.mjs` 覆盖。下表为 2026-12-12 原始记录，保留备查。

| 项 | 内容 |
|---|---|
| **现象** | e2e 50 场景的截图清单里有 `plans-*`、`profile-*`、`products-admin-*`，但**没有 `templates-*` 与 `addresses-*`**。 |
| **证据** | `.build/lead-verify/e2e-facet/` 的 50 张 PNG 中无这两个前缀。 |
| **影响** | 这两个页面只有实现方探针覆盖（模板 14/14、地址簿 10/10），**没有浏览器级回归**。将来改动若破坏它们，e2e 不会红。 |
| **建议** | 由测试专员补 2–4 个场景：`templates-list`、`template-rename`、`addresses-list`、`addresses-set-default`。 |

---

## K-04 · 工程目录积累约 2.4 GB 的 `.qa-*` 临时目录

> **状态更新（2026-12-13 16:33 实测）**：`工程/` 下 `.qa-*` 已降至 **8 个 / 414.1 MB**（`.build` 同期 **306.6 MB**）；`D:\sxg-scratch` 已承接迁移。下表「40+ 个 / 2.4 GB」为 2026-12-12 原值。

| 项 | 内容 |
|---|---|
| **现象** | `工程/` 下有 40+ 个 `.qa-*` 目录（历次 e2e 的 Chrome profile），合计约 **2.4 GB**。 |
| **证据** | 目录体积扫描：`.build` 744 MB、`.qa-cr05-verify` 276 MB、`.qa-d1` 249 MB 等。 |
| **影响** | 备份变慢（首次压缩跑了 10 分钟未完成）、磁盘占用。**不影响功能**。 |
| **为什么不现在删** | 里面可能有排查用的历史证据；夜间无人确认。 |
| **建议** | 用户在场时确认后批量删除 `.qa-*`（保留 `.build` 下必要产物）。 |

---

## K-05 · 首次备份耗时过长（已用定向备份绕过）

> **状态更新（2026-12-13 实测）**：`备份\` 目录现只剩 `20261212-224027`（**29.1 MB**）与 `定期购-exe-before-buildfix-20261213.exe`（27.3 MB）；交接文档提到的 215 MB / 412 MB 两个旧包**已不存在**（「清理旧备份」待办已无对象）。`tools/backup.mjs` 复核仍未创建。

| 项 | 内容 |
|---|---|
| **现象** | `Compress-Archive` 直接压 `工程/*` 超 10 分钟未完成。 |
| **原因** | 包含 `node_modules`、`.build`、40+ 个 `.qa-*`。 |
| **已采用方案** | **定向备份**：只压 `src/ docs/ tools/` + 根文件（169 个文件 / 1.4 MB）+ 小程序全量（188 文件 / 0.41 MB）+ exe。约 20 秒完成。 |
| **脚本位置** | 建议固化为 `tools/backup.mjs`（尚未创建）。 |

---

## K-06 · 微信开发者工具 CLI 冷启动必崩 / GPU 白屏（本机环境问题）

| 项 | 内容 |
|---|---|
| **现象** | 由 `cli.bat` 冷启动 IDE 时，CLI 停在 `- 准备中`，2–5 秒后 IDE 生成 41–43 MB Crashpad dump，CLI 无输出直至超时/退出码 1；直接启动 exe 立即 exit 0；仅加 `--no-sandbox` 时窗口出现但白屏卡死（`Responding=false`、端口 43417 不响应）。 |
| **证据** | 2026-12-13 三次复现：`8e49a0ce…`@16:02:31、`b84ef1b4…`@16:08:17、`dfdf1972…`@16:11:28（各约 43 MB，目录 `...\Crashpad\reports\`）；WeappLog 显示 `loginStatus: 'SUCCESS'`、CLI 已连上并收到 `PREVIEW`，随后在 `vendor-timeline getOnlineConfig / getUsageRateList` 后中断。 |
| **根因（本机）** | ① 环境变量 `ELECTRON_RUN_AS_NODE=1` 泄漏，直接启动被 Electron 当作 Node 运行 → 秒退；② CLI 冷启动路径必崩，仅 `--no-sandbox` 仍 GPU 白屏，需 `--disable-gpu --disable-gpu-compositing`。 |
| **影响** | 阻塞 `cache --clean=compile` 与冷启动式 preview/upload；不阻塞「IDE 已运行后」的 CLI 调用。 |
| **workaround** | 清 `ELECTRON_RUN_AS_NODE` → 手动 `Start-Process '微信开发者工具.exe' -ArgumentList '--no-sandbox','--disable-gpu','--disable-gpu-compositing'` → 等「项目列表」窗口且 `Responding=True`（约 20–25 秒）→ 再跑 `cli.bat preview/upload`。详见交接 §4.3 与 `.dsh\artifacts\dingqigou-20261213\upload-report.md` §2.3。 |
| **备注** | 2026-12-13 16:21 按该配方成功上传 v1.5.0（CLI `√ upload`，exit=0）；`cache --clean` 三次均未成功。 |

---

## 记录时间
2026-12-12 夜（用户离场期间由 Lead 记录）；2026-12-13 16:29–16:40 由 `mode6-rnd` 订正 K-01 / K-02 / K-04 / K-05 状态并新增 K-06（只做事实订正，未改动原始记录）。
