# 11 · 「定期购」APK 技术路线调研与可行性验证

| 项 | 值 |
|---|---|
| 文档定位 | apk 交付路线选型 + 本机可行性实测证据 |
| 调研日期 | 2026-10-11 |
| 执行 | apk-scout（task-3） |
| 实验目录 | `定期购工程/.build/apk-probe/` |
| 结论状态 | **已验证**：命令行链路可造出可安装签名的 apk，且内含与网页端逐字节相同的资源；**未验证**：apk 在真机/模拟器上的实际运行（本机无 emulator / 无设备） |

---

## 0. 用户硬要求（本方案的约束条件，不可妥协）

> 「同时生成 exe 和 apk，要确保 exe 文件和 apk 文件都指向同一个系统，apk 也是网页端，只是改为适配手机浏览器的 UI 格式界面。」

拆成四条可检验的判据：

| # | 判据 | 本方案如何满足 | 证据 |
|---|---|---|---|
| C1 | apk 与 exe 指向**同一个系统** | 两者加载**同一份** `index.html` + `src/**`（同一个 git 工作树里的同一批文件），无第二套实现 | 实测 E：68 个文件 SHA-256 逐一相同 |
| C2 | apk 里跑的就是**网页端**，不是另写的原生 UI | apk 内是 `WebView` + 网页资源；Java 侧只有一个 Asset 映射与「禁长按/禁回弹」的壳级设置，**零业务逻辑** | `p2-webview/src/.../MainActivity.java`（约 170 行，无业务代码） |
| C3 | 差异**只允许**在移动端适配 | 不新增、不修改任何样式断点；直接复用已有 `src/styles/responsive.css`（仅 `min-width`）。**本轮未改动 `src/**` 任何一个字节** | 实测 F：apk 内资源与源逐字节一致 |
| C4 | 要能同时产出 exe 与 apk | exe 走原有 `tools/build-exe.mjs`（未改动）；apk 走新增 `.build/apk-probe/` 内的构建器 | 两条链产物并存于 `out/` |

**一条关键设计决定**：apk 里**不能**用 `file://` 直接加载 `index.html`。原因是本项目是零依赖原生 ESM（`main.js` 里还有动态 `import()`），而 `file://` 下 ES module 会被 CORS 拦截 → 必然白屏。必须把网页资源放到一个 **http(s) 虚拟源**上加载。这一点有实测证据（实测 A），也是本方案与「随便套个 WebView 壳」的本质区别。

---

## 1. 本机工具链探测（真实命令 + 真实输出）

探测时间 2026-10-11 10:27～11:55。

### 1.1 探测结果汇总

| 工具 | 结果 | 路径 / 版本 |
|---|---|---|
| Java 运行时 | ✅ 有 | `java 24.0.1`（Oracle JRE 24，`C:\Program Files\Common Files\Oracle\Java\javapath\java.exe`） |
| Java 编译器 | ✅ 有（两个） | `javac 24.0.1`（同上）；`javac 21.0.1`（`C:\Program Files\Amazon Corretto\jdk21.0.1_12\bin\javac.exe`） |
| `JAVA_HOME` | ✅ 有 | `C:\Program Files\Amazon Corretto\jdk21.0.1_12` |
| **Android SDK** | ✅ **有（完整）** | `C:\Android\Sdk` |
| ├ build-tools | ✅ 35.0.0 | `aapt2 2.19-11948202`、`d8 8.6.2-dev`、`zipalign.exe`、`apksigner.bat`、`aapt.exe(v0.2)` |
| ├ platforms | ✅ android-35 | `C:\Android\Sdk\platforms\android-35\android.jar` |
| └ cmdline-tools | ✅ latest | `apkanalyzer.bat`、`sdkmanager.bat`、`avdmanager.bat` |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | ❌ **未设置** | 均为空 —— 但 SDK 实际存在，需显式指定路径 |
| `adb` | ✅ 有 | `1.0.41 / 33.0.2-8557947`，`C:\platform-tools\adb.exe`（另有一份在 `C:\Android\Sdk\platform-tools`） |
| `keytool` | ✅ 有 | Corretto 21 自带 |
| **`gradle`** | ❌ **没有** | PATH 上无 `gradle` / `gradle.bat` |
| Android Studio | ❌ 没有 | — |
| **emulator** | ❌ **没有** | SDK 内无 `emulator/` 目录 |
| **system-images** | ❌ **没有** | 无任何 AVD；`avdmanager list avd` 输出为「Available Android Virtual Devices:」（空） |
| 已连接设备 | ❌ **没有** | `adb devices -l` 输出仅 `List of devices attached`（无设备行） |
| `7z` | ❌ 没有 | — |
| `flutter` / `dart` | ❌ 没有 | — |
| Node.js | ✅ 有 | `v24.19.0` |
| Python | ✅ 有 | `3.14.7` |
| Chrome / Edge | ✅ 有 | `C:\Program Files\Google\Chrome\Application\chrome.exe` 等（用于实测 A/D） |
| `pwsh`（PowerShell 7） | ❌ 不在 PATH | 系统只有 Windows PowerShell 5.1：`C:\windows\System32\WindowsPowerShell\v1.0\powershell.exe` |
| **`.ps1` 脚本执行** | ❌ **被策略禁止** | 见 1.3 |

### 1.2 原始命令与输出

```powershell
PS> java -version
java version "24.0.1" 2025-04-15
Java(TM) SE Runtime Environment (build 24.0.1+9-30)
Java HotSpot(TM) 64-Bit Server VM (build 24.0.1+9-30, mixed mode, sharing)

PS> javac -version
javac 24.0.1

PS> where.exe gradle
（无输出，未找到）

PS> $env:ANDROID_HOME ; $env:ANDROID_SDK_ROOT     # 均为空
PS> $env:JAVA_HOME
C:\Program Files\Amazon Corretto\jdk21.0.1_12

PS> adb version
Android Debug Bridge version 1.0.41
Version 33.0.2-8557947
Installed as C:\platform-tools\adb.exe

PS> adb devices -l
List of devices attached          # ← 空，没有设备

PS> & "C:\Android\Sdk\cmdline-tools\latest\bin\avdmanager.bat" list avd
Available Android Virtual Devices:   # ← 空，没有 AVD

PS> & "C:\Android\Sdk\build-tools\35.0.0\aapt2.exe" version
Android Asset Packaging Tool (aapt) 2.19-11948202

PS> & "C:\Android\Sdk\build-tools\35.0.0\d8.bat" --version
D8 8.6.2-dev (build abaab469b5ebd4dd2bb91ba0ed6f45277faae4ca ...)

PS> Get-ChildItem C:\Android\Sdk                    # 顶层
.temp  build-tools  cmdline-tools  licenses  platform-tools  platforms
# 注意：没有 emulator/，没有 system-images/，没有 ndk/，没有 sources/
```

### 1.3 两个必须先解决的**环境坑**（否则任何脚本都跑不起来）

| 坑 | 现象 | 解决 |
|---|---|---|
| **A. `pwsh` 不在 PATH** | `pwsh -File xxx.ps1` → `无法将"pwsh"项识别为 cmdlet` | 改用 **Node.js** 驱动构建（`node xxx.mjs`），可执行文件一律用**绝对路径**调用 |
| **B. `.ps1` 被执行策略禁止** | `& .\build-minimal.ps1` → `无法加载文件 ... 在此系统上禁止运行脚本` | 同样落到 Node；不在本方案里改机器安全策略 |

> 结论：**apk 构建链必须用 Node 驱动**。这不是风格偏好，是本机环境的事实约束。所有实验脚本因此都是 `.mjs`，只用 `node:child_process` + 绝对路径。

---

## 2. 候选方案对比（≥3 个）

体积一栏：**带 ✅ 的是本机实测值**；其余为公开资料的量级参考，已标注为「未验证」。

| # | 方案 | 依赖 | 构建链 | apk 体积（含本项目 ~1.0 MB 网页资源） | 离线可用 | **能否共用同一份 `src`** | 维护成本 | 签名要求 |
|---|---|---|---|---|---|---|---|---|
| **甲** | **WebView 壳 + 本地资源（手工构建）**<br>本方案 | JDK + Android SDK build-tools/platform + Node（**不需要 Gradle / Android Studio**） | `aapt package -A` → `javac` → `d8` → 加 `classes.dex` → `zipalign` → `apksigner` | **✅ 实测 1,033.7 KB / 1,058,459 字节**<br>（其中网页资源 1,002.4 KB、dex 7,244 B、图标 413 B） | ✅ 完全离线（资源在 apk 内，自定义 `WebViewClient` 映射） | ✅ **是**：`index.html` + `src/**` 原封不动装进去，**已实测逐字节一致** | 低—中：约 300 行构建/壳代码，**但只在本项目内**，无第三方依赖升级压力 | 调试用 `keytool` 自签名即可；上架需正式 keystore（保 25 年） |
| **乙** | Capacitor / Cordova 类 | Node + npm 依赖树 + Gradle + Android SDK +（Capacitor 还要 AndroidX） | `npm install` → `npx cap add android` → Gradle 构建（**需要联网拉依赖**） | 未验证。公开资料称远大于 Cordova（[capacitor#1922](https://github.com/ionic-team/capacitor/issues/1922) 标题即"Why is Capacitor APK so much bigger than Cordova APK?"）；Cordova 空工程常见为**数 MB 量级**（[SO 29790810](https://stackoverflow.com/questions/29790810/how-much-overhead-does-apache-cordova-add-to-an-app)）。**本机无 Gradle，本轮无法实测** | ✅ 可以（webDir 打进 assets） | ⚠️ 能共用，但典型做法是**再走一次前端构建**（bundler），与本项目「零构建、直接 ESM」的架构冲突 | 高：npm 依赖 + Gradle 版本 + 每年大版本升级；`npx cap sync` 会覆盖 `android/` | 同上，另需处理 Gradle 的 signingConfig |
| **丙** | PWA / TWA | **必须**有可公开访问的 HTTPS 站点 + Chrome + `assetlinks.json`（[TWA 需 Digital Asset Links 校验](https://developer.android.google.cn/training/app-links/configure-assetlinks)） | 站点部署 → 生成 assetlinks → 打包 TWA 壳（仍要 Gradle 或 Bubblewrap） | TWA 壳很小（百 KB 级，未验证） | ❌ **不能离线**：TWA 的本质是加载远端站点，断网即不可用 | ❌ 不是"把同一份文件装进去"，而是"指向远端同一套站点" | 中：需长期维护域名/证书/assetlinks | 同甲，另需 Play 上架 + 域名验证 |
| **丁** | 纯 PWA（不加壳，浏览器"添加到主屏幕"） | 一个 manifest + Service Worker + HTTPS | 无需 Android 构建 | 0（不产 apk） | ✅ 可离线（靠 SW 缓存） | ✅ 完全共用 | 低 | **不产出 apk** |
| **戊** | 单一 HTML 内联打包（把所有 ESM/CSS 打进一个 `.html`） | Node（zlib/字符串处理） | 自定义内联脚本 → 单个 html → 仍是甲的一部分 | 同甲 | ✅ | ⚠️ 共用的是**源**，但需要一步"构建"，与"零构建"冲突；且会与 `file://` 限制纠缠 | 中：需要自己写并维护内联打包器 | — |

### 2.1 为什么本轮不选丙（TWA）——决定性的三条

1. **不满足 C2/C1 的实质**：TWA 指向远端站点，用户拿到的是一个"浏览器外壳 + 书签"，**断网就打不开**，与 `exe`（完全离线的单文件）根本不是同一个交付形态。
2. **本项目没有后端、没有公网域名**（零依赖 SPA + 本地 mock），TWA 的前提（公开 HTTPS + Digital Asset Links）**在当前形态下不成立**。
3. **`file://` 陷阱同样存在**：如果试图把 TWA 降级成"本地加载"，会立刻撞上实测 A 的 ESM 限制。

### 2.2 为什么本轮不选乙（Capacitor/Cordova）——与本项目架构冲突

- 本项目的第一性特征是**零依赖、零构建**（README / 架构文档明确），`index.html` 直接 `<script type="module" src="./src/js/main.js">`。
- Capacitor/Cordova 的价值在于「把已有的 npm 前端工程打包」，会引入 npm 依赖树、Gradle、以及一次额外的前端构建/拷贝步骤。为了一个 1 MB 的静态站点引入这套东西，收益为负。
- 丙的既有先例（`工程-miniprogram`）已经用**同一套判断**否决过 uni-app：其 README 写明「原生方案不引入 npm 依赖与构建链，与工程原有的『零依赖、无构建』铁律冲突面最小」。本方案沿用了这一判断，**保持两端决策一致**。

---

## 3. 可行性实测（真实命令 + 真实输出，失败也记录）

所有实验脚本与日志都在 `.build/apk-probe/`：脚本 `*.mjs`，日志 `logs/*.log`。

### 实测 A · `file://` 下 ES module 是否可用 → **失败**（这决定了整个架构）

`.build/apk-probe/esmt/file-esm.html` 里做动态 `import('./mod.js')`，分别用 `file://` 与 `http://` 打开，用 headless Chrome `--dump-dom` 读结果：

```powershell
PS> & chrome.exe --headless=new --disable-gpu --no-sandbox `
     --user-data-dir=... --virtual-time-budget=4000 --dump-dom `
     "file:///C:/shuangxiugou/定期购工程/.build/apk-probe/esmt/file-esm.html"

<div id="r">MODULE_FAIL:TypeError:Failed to fetch dynamically imported module:
 file:///C:/shuangxiugou/%E5%AE%9A%E6%9C%9F%E8%B4%AD%E5%B7%A5%E7%A8%8B/.build/apk-probe/esmt/mod.js</div>

# 同一页面改用 http:// 提供：
PS> ... --dump-dom "http://127.0.0.1:18099/file-esm.html"
<div id="r">MODULE_OK:loaded</div>
```

**结论（已验证）**：`file://` 下 ESM 被拦，`http(s)://` 正常。→ **apk 必须给网页资源一个 http(s) 虚拟源**，不能 `loadUrl("file:///android_asset/index.html")`。

### 实测 B · 无 Gradle 全命令行能否造出 apk → **成功**

`.build/apk-probe/build-minimal.mjs`（P1，最小 Hello-World 壳）：

```
===== [4] aapt2 link =====            [exit] 0   base apk 1935 bytes
===== [5] javac (Corretto 21, --release 17) =====   [exit] 0   class files: 4
===== [6] d8 -> dex =====             [exit] 0   classes.dex (1880 bytes)
===== [7] inject classes.dex =====    entries = AndroidManifest.xml, res/..., resources.arsc, classes.dex
===== [8] zipalign =====              [exit] 0   5012 bytes
===== [10] apksigner sign =====       [exit] 0
===== [11] apksigner verify =====
Verifies
Verified using v1 scheme (JAR signing): true
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
APK: .build/apk-probe/out/p1-toolchain-check.apk   size: 12771 bytes = 12.5 KB
P1 RESULT: SUCCESS
```

**结论（已验证）**：本机**不需要 Gradle、不需要 Android Studio**，靠 `aapt2 + javac + d8 + zipalign + apksigner` 就能造出**已签名可安装**的 apk。

### 实测 C · aapt2 故障矩阵 → 定位到**唯一的真实元凶：非法 PNG**

`.build/apk-probe/aapt2-matrix.mjs`，结果（完整日志 `logs/p5-aapt2-matrix.log`）：

| # | 调用 | 退出码 | 判定 | 原始输出摘要 |
|---|---|---|---|---|
| 1 | 逐文件 compile · ASCII 路径 · 规范 PNG | 0 | OK | (no output) |
| 2 | 逐文件 compile · ASCII 路径 · **篡改 IDAT 的 PNG** | **3221225477** | **CRASH 0xC0000005** | (no output) |
| 3 | 逐文件 compile · ASCII 路径 · XML values | 0 | OK | (no output) |
| 4 | 逐文件 compile · 中文路径 · 规范 PNG | 0 | OK | (no output) |
| 5 | 逐文件 compile · 中文路径 · XML values | 0 | OK | (no output) |
| 6 | 逐文件 compile · 输出到中文路径 | 0 | OK | (no output) |
| 7 | `--dir` · ASCII 路径（输入+输出） | 0 | OK | (no output) |
| 8 | `--dir` · **中文路径输入** | 1 | FAIL | `error: failed to open directory: 系统找不到指定的文件。 (2).` |

> `3221225477` = `0xC0000005` = `STATUS_ACCESS_VIOLATION`（进程直接崩，无任何错误信息）

legacy `aapt.exe` 对**同一个坏 PNG**给出了可读的报错（这是我最终定位问题的关键证据）：

```
libpng error: IDAT: incorrect data check
ERROR: Failure processing PNG image C:\Android\sxgprobe\res\mipmap-mdpi\ic_launcher.png
```

**结论（已验证）——两条独立的坑，必须分开对待**：

1. **非法 PNG 会让 aapt/aapt2 崩或报错**，且 **Chrome / System.Drawing 却能正常显示它**（我用 headless Chrome 验证过那张图 `IMG_OK 1x1`）。→ **「浏览器能显示」≠「aapt 能用」**；凡是喂给 aapt 的位图，必须用真正合规的编码器产出（本项目改进后的做法：用 `node:zlib` 真 deflate + 正确 CRC32/Adler-32 生成 PNG）。
2. **`aapt2 compile --dir <中文路径>` 读不到目录**（err 2）。逐文件编译、`--java` 写中文路径、`link`、`aapt package` 在中文路径下**均正常**。→ 规避办法：**逐文件 `compile`**（而不是 `--dir`），或把资源暂存到纯 ASCII 路径。

### 实测 D · 决定最终链路：`aapt package -A` 一条命令搞定资源 + assets → **成功**

`.build/apk-probe/chain-decide.mjs`（中文路径与 ASCII 路径各跑一遍）：

```
########## 中文路径: C:\shuangxiugou\定期购工程\.build\apk-probe\p8-cjk ##########
  legacy apk 313357B，条目 71 个
    AndroidManifest.xml
    assets/index.html
    assets/src/assets/version.json
    assets/src/js/api/mock-api.js
    ...
  link apk 1631B，条目 3 个（注意有没有 assets/）
  --java 产物: com\sxg\p8\R.java

########## ASCII 路径: C:\Android\sxgstage8 ##########
  legacy apk 313357B，条目 71 个
    （与中文路径完全相同的 71 个条目）

| # | 调用 | 退出码 | 产出 |
| 1 | [中文路径] aapt2 compile 逐文件 PNG | 0 |  |
| 2 | [中文路径] aapt2 compile 逐文件 XML | 0 |  |
| 3 | [中文路径] aapt2 link | 0 | 1631B |
| 4 | [中文路径] legacy aapt package -A assets | 0 | 313357B |
| 5 | [ASCII] aapt2 compile 逐文件 PNG | 0 |  |
| 6 | [ASCII] aapt2 compile 逐文件 XML | 0 |  |
| 7 | [ASCII] aapt2 link | 0 | 1631B |
| 8 | [ASCII] legacy aapt package -A assets | 0 | 313357B |
```

**结论（已验证）**：
- legacy `aapt package -A <assets>` **一条命令**同时产出 `resources.arsc` + 二进制 `AndroidManifest.xml` + `R.java` + `assets/**`，**中英文路径均成功、产物字节数完全相同（313357 B / 71 条目）**。
- `aapt2 link` **不支持 `--assets`**：`unknown option '--assets'`（assets 不是编译型资源）。
- `-A <dir>` 的语义是「把该目录**内容**直接放进 apk 的 `assets/`」，不会保留目录名。

→ 因此最终构建链简化为：**`aapt package -A`（资源+assets+R.java 一步到位）→ `javac` → `d8` → 追加 `classes.dex` → `zipalign` → `apksigner`**，只剩**一次** zip 操作。

### 实测 E · 正式壳 apk（含真实网页端）构建 → **成功**

`.build/apk-probe/build-webview-aapt.mjs`（P2b，日志 `logs/p2b-build.log`）：

```
files: 68 | payload: 1026467 bytes = 1002.4 KB
staged asset files: 68 | icon: 413 bytes
===== [4] aapt package: resources + assets + R.java in ONE command =====
base apk: 313840 bytes
entries: 71
  OK   assets/index.html
  OK   assets/src/js/main.js
  OK   assets/src/styles/responsive.css
  OK   AndroidManifest.xml
  OK   resources.arsc
===== [5] javac =====   sources: R.java, MainActivity.java   class files: 7
===== [6] d8 -> classes.dex =====    classes.dex(7244B)
===== [7] append classes.dex =====   entries after dex injection: 72 | classes.dex = true
===== [8] zipalign + sign =====
Verifies
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
APK: .build/apk-probe/out/dingqigou-webview-aapt.apk
size: 1058459 bytes = 1033.7 KB
P2b RESULT: SUCCESS
```

### 实测 F · 独立回读校验：apk 内的网页端 == 项目源？ → **逐字节相同**

用 `.build/apk-probe/verify-apk.mjs` 独立回读 apk（不依赖构建脚本的自述），对 `index.html` + `src/**` 逐个算 SHA-256 与源文件比对：

```
APK size = 1058459 bytes
SHA-256 = 2b887e49943dc26d2fac08b7e040927e7fd12d840c5d892ec7d3f17d90aacf85   （2026-10-11 本轮最终构建）
  源文件数: 68
  哈希一致: 68
  内容不同: 0
  apk 里缺失: 0
  apk 里多出: 0
结论：apk 内的网页端与项目源 【逐字节完全一致】
```

用外部工具 `apkanalyzer` 独立读清单（不是我自己的构建脚本）：

```
$ apkanalyzer.bat manifest print dingqigou-webview-aapt.apk
<manifest android:compileSdkVersion="35" package="com.sxg.dingqigou" ...>
    <uses-sdk android:minSdkVersion="21" android:targetSdkVersion="35" />
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:label="SXG" android:icon="@ref/0x7f010000"
                 android:allowBackup="false" android:hardwareAccelerated="true"
                 android:usesCleartextTraffic="false">
        <activity android:name=".MainActivity" android:exported="true" android:launchMode="2" ...>
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
```

**结论（已验证）**：C1/C3 成立 —— apk 内装的**就是同一份网页端**，`index.html` 与 67 个 `src/**` 全部 SHA-256 一致，没有任何第二套实现、没有改一个字节的样式。

### 实测 G · 运行时启动验证（**非真机**，等价承载方式复现）→ **成功**

**先说明局限**：本机**无 emulator、无 system-image、无已连接设备**（见 §1.1），因此**无法在 Android 上真正跑这个 apk**。这是本次调研最重要的未验证项。

**替代做法（并说明其边界）**：apk 壳的关键机制是「把网页端放到一个 http(s) 虚拟源上，ESM 正常、localStorage 正常」。这一机制可在桌面 Chrome 上**等价复现**：用 Node 起静态服务器（MIME 表与 404/深链接回退策略与壳里的 `AssetClient` 对齐），把**同一份** `index.html` + `src/**` 喂进去，通过 **DevTools Protocol** 观察启动。

> 为什么用 CDP 而不是 `chrome --dump-dom`：后者在本应用上会挂住（应用内有跨标签同步/常驻逻辑，稳定态判据迟迟不满足），CLI 无法自行决定「何时算加载完」。CDP 可以自己轮询 DOM 并拿到 console 与截图。

结果（`.build/apk-probe/render-cdp.mjs`，日志 `logs/p4-render.log`）：

```
=== 启动状态（轮询 269 ms 后）===
  readyState: complete
  bootPlaceholder: false        ← 首屏占位已被移除，说明 boot() 跑完
  viewClass: page page--home    ← 首页已挂载
  hasHeader: true               ← 顶部导航已渲染
  hasTabbar: true               ← 移动端底部 TabBar 已渲染
  fatal: false                  ← 没有出现致命错误页
  productCards: 0               ← 此刻骨架屏尚在（数据异步）
  skeleton: 6
  bodyLen: 8790
  lsKeys: 9                     ← localStorage 可用（sxg 前缀键 9 个），store.js 正常

=== 页面可见文本 ===
  定期购 · 搜你想买的 搜索商品 🔍 搜索 热门： 耳机 保温杯 车厘子 抽纸 大米 台灯 最近高频搜索榜 日榜 周榜 ...

=== 本地资源请求（前 25 条）===
  200  /index.html
  200  /src/styles/tokens.css
  200  /src/styles/base.css
  ... （略）
  总请求 36，非 2xx 0        ← 36 个请求全部 200，零 404
=== 控制台 === （无）
=== 失败请求 === （无）

desktop metrics: {"vw":1280,"scrollW":1280,"overflow":false,"tabbarDisplay":"none"}
```

截图证据（均存于 `out/`）：

- **手机视口 390×844**（`out/p4-mobile-390x844.png`）：头部「定期购·搜你想买的」+ 登录按钮、搜索框与热搜词、最近高频搜索榜（10 条带价格与搜索次数）、底部 5 项 TabBar（首页/分类/购物车/订单/我的）全部正常渲染，**无横向溢出**。
- **桌面视口 1280×900**（`out/p4-desktop-1280x900.png`）：切到顶部导航（首页/分类/我的订单/定期购），**TabBar 自动隐藏**（`tabbarDisplay: "none"`），榜单变成左右双列 —— 说明 `responsive.css` 的 `min-width` 断点工作正常，**桌面端观感未被破坏**。
- 两项均 `overflow: false`（`scrollWidth == innerWidth`），满足项目对响应式的硬性要求。

**结论（已验证 / 有边界）**：网页端在「http 虚拟源 + 移动视口」这一承载方式下**能完整启动并正确渲染**，无控制台报错、无 404、localStorage 可用；且桌面端形态同步保持正确。**这不等于「apk 已在 Android 上跑通」**（见 §6 未验证项）。

---

## 4. 推荐方案

### 4.1 推荐：方案甲 · WebView 壳 + 本地资源，Node 驱动的命令行构建

```
index.html + src/**            ← 唯一真源，apk 与 exe 共用，apk 侧只读、不改一字节
        │
        ├─→ tools/build-exe.mjs（原有，未改动）        →  定期购.exe（Node SEA + 内嵌资源 + 本地静态服务器）
        │
        └─→ .build/apk-probe/build-webview-aapt.mjs    →  定期购.apk
                │  aapt package -A  → 资源+assets+R.java（一条命令）
                │  javac --release 17
                │  d8 --min-api 21
                │  追加 classes.dex（唯一一次 zip 操作）
                │  zipalign -p 4
                └─ apksigner sign（v1+v2+v3）
```

**壳的实现要点**（`p2-webview/src/com/sxg/dingqigou/MainActivity.java`）：

1. `WebView` 加载 `https://appassets.androidplatform.net/index.html`（**虚拟 https 源**）。
2. 自定义 `WebViewClient.shouldInterceptRequest` 把该源的请求映射到 apk 内 `assets/`，按扩展名给 MIME，缺静态资源回 404、页面深链接回退 `index.html`（**与 exe 内静态服务器同策略**）。
3. **不引 androidx.webkit**（不用 `WebViewAssetLoader`），只用 framework API —— 与本项目「零依赖」铁律一致，也让 `javac`/`d8` 不需要额外 classpath。
4. 关键开关：`setJavaScriptEnabled(true)`、`setDomStorageEnabled(true)`（`store.js` 依赖 localStorage）、`setAllowFileAccess(false)`、`setCacheMode(LOAD_NO_CACHE)`。
5. 壳级移动端修饰**仅限**：禁长按选择/高亮、禁回弹光效、系统返回键优先走 WebView 历史。**不含任何业务逻辑，不改页面**。
6. 兜底：`src/js/api/storage.js` 在 localStorage 不可用时本就会降级为内存模式，所以即使某个 WebView 禁用了 DOM storage，页面也不会崩（只是刷新不保留数据）。

**选它的理由**：唯一同时满足 C1（同一份源，已实测逐字节一致）、C2（跑的就是网页端）、C3（不改样式）、且**不需要 Gradle / Android Studio / 联网拉依赖**、**完全离线**、体积最小（1.03 MB）的方案。

### 4.2 次选与不选

- **不够用时的次选**：若将来平台化需求上升（需要原生插件、推送、文件系统 API），再评估 Capacitor；但**本期不需要**。
- **明确不选 TWA/PWA（丙丁）**：不满足「离线」「同一份文件」，且本项目无公网域名，前提不成立。
- **戊（单页内联）**：只在**无法使用 http 虚拟源**的极端降级场景（例如某些定制 WebView 拦不到请求）才需要。届时把 `index.html` + `src/**` 内联成一个 html 仍是**从同一份源派生**，不违反 C1；但要多维护一个打包器，非必要不用。

---

## 5. 与既有同源先例 `工程-miniprogram` 的关系

先例位置：`C:\shuangxiugou\工程-miniprogram\`（同一个应用的**微信小程序端**）。

### 5.1 先例的思路（已读其 README 与目录）

| 层面 | 先例的做法 |
|---|---|
| 逻辑层 | `tools/port-core.mjs` 把网页版 `src/js/core/*` **自动移植**（只做 ESM→CommonJS 机制转换，业务逻辑一行未改），并逐项校验导出面 |
| 存储层 | 手写 `utils/api/storage.js` 适配层，**接口与网页版 `storage.js` 完全一致**，后端换成 `wx.setStorageSync` |
| UI 层 | **按小程序规范重写**（WXML + WXSS + setData）——因为小程序没有 DOM |
| 设计令牌 | 从 `tokens.css` 逐项搬到 `tokens.wxss`，`px → rpx` |
| 为什么不用 uni-app | README 原话：「原生方案不引入 npm 依赖与构建链，与工程原有的『零依赖、无构建』铁律冲突面最小」 |

### 5.2 能复用什么、不能复用什么

| 先例要素 | 对 apk 是否可复用 | 说明 |
|---|---|---|
| **「不引入 npm / 构建链」的判断** | ✅ **完全可复用（已复用）** | 这正是本方案否决 Capacitor/Cordova、改走命令行工具链的依据；两端决策因此一致 |
| `port-core.mjs` 这类**移植 + 导出面逐项校验**方法论 | ✅ 方法论可复用 | apk 这边对应的是 `verify-apk.mjs`：**逐文件 SHA-256 比对**，同样用「自动校验」代替「人工肉眼看」 |
| `storage.js` 适配层 | ❌ **不需要** | 小程序需要它是因为 `wx.setStorageSync` ≠ `localStorage`；而 WebView **原生就有 localStorage**，`src/js/api/storage.js` **零改动直接用**。这是 apk 比小程序省事的地方 |
| 重写 UI（WXML/WXSS） | ❌ **不需要，且必须不做** | 小程序没有 DOM 才被迫重写；WebView 有完整浏览器环境，**照用同一份 HTML/CSS/JS 即可**。强制重写反而会违反 C2/C3 |
| `tokens.wxss`（px→rpx） | ❌ 不需要 | 沿用 `tokens.css`，断点复用 `responsive.css` |
| **「数据如何在没有后端的情况下搬过去」** | ✅ 思路一致，实现更简单 | 先例靠 `wx.setStorageSync` 本地持久化 + 本地 mock 数据；apk 靠 WebView 的 localStorage + 同一套 `mock-api.js`。**本项目本来就没有后端**，所以「数据搬过去」在 apk 上等价于「什么都不用搬」——资源进 apk 即可 |

### 5.3 一句话结论

先例的**判断标准（零依赖、无构建、自动校验导出面/一致性）可以直接继承**；但它的**具体工作（移植 core、重写 UI、适配存储）在 apk 场景下绝大部分不需要做** —— 因为 WebView 就是浏览器，同一份网页端能原样运行。**小程序是"另一套 UI 并存"，apk 是"同一套 UI 换承载"**，这是两者最本质的差别，也决定了 apk 的成本远低于小程序端。

---

## 6. 结论：已验证 vs 未验证 / 推断

### 6.1 已验证（有真实命令与输出，见 §3）

| 结论 | 证据 |
|---|---|
| 本机有**完整 Android SDK + JDK**，但**没有 Gradle / Android Studio / emulator / system-image / 已连接设备**；`ANDROID_HOME` 未设置 | §1.1 命令与输出 |
| `pwsh` 不在 PATH，且 `.ps1` 被执行策略禁止 → **构建链必须用 Node 驱动** | §1.3 |
| `file://` 下 ES module 被拦截，`http(s)://` 正常 → apk 必须用虚拟 http(s) 源 | 实测 A |
| **无 Gradle 的全命令行链能造出已签名 apk**（v1+v2+v3 校验通过） | 实测 B（P1，12.5 KB） |
| 非法 PNG 会让 `aapt`/`aapt2` 崩或报 `libpng error`，**而浏览器却能正常显示它** | 实测 C |
| `aapt2 compile --dir <中文路径>` 读不到目录；**逐文件 compile / `--java` / `link` / `aapt package` 在中文路径下均正常** | 实测 C、D |
| `aapt package -A` **一条命令**产出 资源 + assets + R.java；中英文路径产物**字节数完全相同** | 实测 D |
| `aapt2 link` 不支持 `--assets` | 实测 D |
| 正式壳 apk 构建成功，**1,033.7 KB / 1,058,459 字节** | 实测 E |
| **apk 内 `index.html` + 67 个 `src/**` 与项目源逐字节一致**（68/68 SHA-256 相同） | 实测 F |
| apk 清单正确：`com.sxg.dingqigou`、minSdk 21、targetSdk 35、LAUNCHER 入口、INTERNET 权限 | 实测 F（apkanalyzer 独立读） |
| 网页端在「http 虚拟源 + 移动视口 390×844」下**完整启动**：36/36 请求 200、零控制台报错、localStorage 可用、TabBar/头部/榜单渲染正确、无横向溢出 | 实测 G |
| 同一份源在**桌面视口 1280×900** 下断点正确（TabBar 隐藏、改顶部导航、双列）→ 响应式未被破坏 | 实测 G |

### 6.2 未验证 / 推断（**不要当作已成立**）

| 项 | 当前状态 | 需要什么才能验证 |
|---|---|---|
| **apk 在真机 / 模拟器上真能启动** | ❌ **未验证**（最关键的缺口）。本机无 emulator、无 system-image、无设备 | 装 emulator + system-image（`sdkmanager "emulator" "system-images;android-35;google_apis;x86_64"`），或插一台开了 USB 调试的安卓机 → `adb install` + 看 `adb logcat` |
| `shouldInterceptRequest` 对**动态 `import()`** 是否稳定被拦到 | ⚠️ 推断可行（该回调覆盖子资源请求），**但未在 WebView 内验证** | 同上，真机跑一次并看请求日志 |
| `WebResourceResponse` 的 MIME 与 `text/javascript` 在**各 Android 版本**的兼容性 | ⚠️ 推断可行（`text/javascript` 是 ESM 标准 MIME），未逐版本验证 | minSdk 21 / 目标机型真机验证 |
| 各厂商 ROM 的 WebView 内核版本差异（老 Chrome 内核可能不支持动态 import） | ⚠️ 未验证。低版本内核可能需要 `--release`/降级写法或提高 minSdk | 真机覆盖测试；必要时把 `minSdkVersion` 从 21 上调 |
| Capacitor / Cordova / TWA 的**具体体积** | ❌ 未验证（本机无 Gradle，无法构建对照）。文中只给公开资料的量级 | 需要联网装 Gradle + npm 依赖后实测 |
| 正式签名（keystore 保管、上架要求） | ⚠️ 仅用调试自签名验证过链路；**未生成正式 keystore** | 交付前生成正式 keystore 并安全保管 |
| 图标为占位纯色 PNG，非设计稿 | ⚠️ 未做。项目已有 `tools/make-icon.mjs` 与 `tools/assets/app-icon-256.png` 可复用 | 用现有图标资源替换 |

### 6.3 风险

| 风险 | 等级 | 缓解 |
|---|---|---|
| **无法真机验证** —— 壳代码可能含只有真机才暴露的问题 | **高** | 优先补齐模拟器/真机；壳代码刻意做到最小（约 170 行、无业务逻辑），把风险面压到Asset 映射这一处 |
| WebView 内核碎片化（老内核不支持 ESM 动态 import） | 中 | 实测 A 证明机制对 **http 源**成立；若目标机型内核过老，可评估「内联单页」降级方案（§4.2 戊）或上调 minSdk |
| 中文路径 + aapt2 的 `--dir` 缺陷，未来换人重写构建脚本时再踩 | 中 | 已在脚本注释与本文件 §3 实测 C 中写死结论与规避办法 |
| 非法 PNG 导致的「莫名崩溃」 | 中 | 构建器已改为**用 node:zlib 真 deflate 生成规范 PNG**；并在文档中明确「浏览器能显示 ≠ aapt 能用」 |
| `src/**` 在本轮期间被**其他 teammate 并发修改**（11:43–11:45 观察到） | 中 | apk 是**构建产物、可重跑**：`node .build/apk-probe/build-webview-aapt.mjs` 即按当时源码重建；`verify-apk.mjs` 会立刻报出差异（本轮就观察到过一次 1 文件差异，重跑后恢复 68/68 一致） |
| 移动端 UI 适配工作量被低估 | 中 | `responsive.css` 已具备 min-width 断点（实测 G 证实手机/桌面两态都正确）；后续只需按需补手机端细节，**不动桌面端** |

### 6.4 预估工作量

| 工作 | 预估 | 说明 |
|---|---|---|
| 构建链打通 | ✅ **本轮已完成** | 已在 `.build/apk-probe/` 落地可复跑脚本 |
| 补真机/模拟器验证 | **0.5–1 人日** | 主要是下载 system-image（约 1–2 GB）与跑通 `adb install` |
| 壳完善（版本号、应用名、图标、启动图、返回键、外链处理） | **0.5–1 人日** | 图标可复用 `tools/assets/app-icon-256.png` |
| 移动端适配收尾（按真机观感微调） | **1–2 人日** | 只加 `min-width` 断点或移动端规则，不碰桌面端 |
| 正式签名 + 产出流程接入（可选并入现有交付脚本） | **0.5 人日** | 生成正式 keystore、`build-webview-aapt.mjs` 增加 `--release-ks` 参数 |
| **合计（到可交付给用户安装）** | **约 2.5–4.5 人日** | 其中约 1 人日是不可压缩的真机验证 |

---

## 7. 复现方式（任何人可重跑）

```powershell
# 前置：本机 Android SDK 在 C:\Android\Sdk，JDK 在 Corretto 21（已在脚本内写死绝对路径）

# P1 · 验证「无 Gradle 命令行链可用」（12.5 KB 的 Hello-World apk）
cd C:\shuangxiugou\定期购工程\.build\apk-probe
node .\build-minimal.mjs                       # → out\p1-toolchain-check.apk

# P2b · 构建正式壳 apk（内嵌同一份 index.html + src/**）
node .\build-webview-aapt.mjs                  # → out\dingqigou-webview-aapt.apk

# P3 · 独立回读校验：apk 内资源 vs 项目源（SHA-256 逐文件）
$env:APK_NAME = "dingqigou-webview-aapt.apk"
node .\verify-apk.mjs                          # → 期望「哈希一致: 68 / 内容不同: 0」

# P4 · 运行时启动验证（非真机；等价承载方式复现）
node .\render-cdp.mjs                          # → out\p4-mobile-390x844.png / p4-desktop-1280x900.png

# 证据矩阵（可选，用于复核 aapt2 的坑）
node .\aapt2-matrix.mjs
node .\chain-decide.mjs
```

脚本与日志清单（均在 `.build/apk-probe/`）：

| 文件 | 作用 |
|---|---|
| `build-minimal.mjs` / `build-minimal.ps1` | 实验 P1；`.ps1` 因策略**不可执行**，保留作反例记录 |
| `build-webview.mjs` | 实验 P2（aapt2 + 自写 zip 注入 assets 版） |
| **`build-webview-aapt.mjs`** | **推荐构建器**（legacy aapt -A 版，链路最短） |
| `verify-apk.mjs` | apk 内资源与源逐文件 SHA-256 比对 |
| `render-cdp.mjs` | CDP 运行时启动验证 + 手机/桌面双视口截图 |
| `aapt2-matrix.mjs` / `aapt2-pathscope.mjs` / `aapt-legacy-probe.mjs` / `chain-decide.mjs` | 故障矩阵与链路选型证据 |
| `esmt/file-esm.html` + `mod.js` | `file://` vs `http://` 的 ESM 对照实验 |
| `p1-minimal/`、`p2-webview/` | 两个最小工程的源码、清单、资源 |
| `out/` | 产物：两个 apk、两张截图、调试 keystore |
| `logs/*.log` | 上述各实验的**完整原始输出** |

---

## 8. 参考资料（含日期）

均为 2026-10-11 查阅；带 ✅ 的是被本文结论直接引用的权威来源。

1. ✅ [Load in-app content（在应用内加载内容）— Android Developers](https://developer.android.google.cn/develop/ui/views/layout/webapps/load-local-content) —— 官方对「shouldInterceptRequest / WebViewAssetLoader 映射到虚拟 http(s) 源」这一做法的说明，是本方案 Asset 映射设计的依据。
2. ✅ [WebViewAssetLoader — Android API reference](https://developer.android.google.cn/reference/androidx/webkit/WebViewAssetLoader) —— 官方推荐用 `https://appassets.androidplatform.net` 作为本地内容的虚拟源；本方案**沿用了同一个源名与语义**，只是为保持零依赖改用手写 `shouldInterceptRequest` 实现。
3. ✅ [配置网站关联性和动态规则（Digital Asset Links）— Android Developers](https://developer.android.google.cn/training/app-links/configure-assetlinks) —— TWA 需要 `assetlinks.json` 做域名关联校验，这是本方案判定「丙（TWA）在当前无公网域名前提下不成立」的依据。
4. [Which versions of iOS and Android webviews already support ES6 modules? — Stack Overflow](https://stackoverflow.com/questions/43890272/which-versions-of-ios-and-android-webviews-already-support-es6-modules) —— 关于 WebView 对 ES module 支持的背景资料（用于评估内核碎片化风险）。
5. [Cannot load ES2015 module because of CORS error · ankidroid/Anki-Android #5400](https://github.com/ankidroid/Anki-Android/issues/5400) —— 真实项目在 WebView 里加载 ES module 撞 CORS 的案例，与本文实测 A 一致。
6. [Why is Capacitor APK so much bigger than Cordova APK? · ionic-team/capacitor #1922](https://github.com/ionic-team/capacitor/issues/1922) —— Capacitor 体积量级的讨论（**本文未实测其具体数值**）。
7. [How much overhead does Apache Cordova add to an app? — Stack Overflow](https://stackoverflow.com/questions/29790810/how-much-overhead-does-apache-cordova-add-to-an-app) —— Cordova 体积量级的讨论（**本文未实测其具体数值**）。
8. [将渐进式 Web 应用添加到 Google Play — Google Codelabs](https://developers.google.com/codelabs/pwa-in-play) —— PWA/TWA 上线路径背景资料。
9. 同源先例：`C:\shuangxiugou\产品\双休购\小程序\README.md`（本地文件，非网络来源） —— 「零依赖、无构建」判断标准的来源，见 §5。

---

## 附：术语与坑位速查

| 术语 / 现象 | 含义 |
|---|---|
| `0xC0000005` / `3221225477` | Windows `STATUS_ACCESS_VIOLATION`，进程崩溃。aapt2 遇到**非法位图**时就是这个（**没有任何错误信息**，极易误判为"路径问题"） |
| `libpng error: IDAT: incorrect data check` | legacy aapt 对同一张坏图给出的可读报错 —— 定位问题的关键线索 |
| `magic value is 0x04034b50 but AAPT expects 0x54504141` | `aapt2 compile -o` 指向**文件**时产出的是 zip（`PK\x03\x04`=`0x04034b50`），而 `link` 要的是 `.flat`（`AAPT`=`0x54504141`）。`-o` 必须指向**已存在的目录** |
| `unknown option '--assets'` | `aapt2 link` 不支持 `--assets`；assets 请用 legacy `aapt package -A` 一步放入 |
| `-A <dir>` 语义 | 把该目录**内容**（不是目录本身）放进 apk 的 `assets/`；要保留层级需自行多嵌一层 |
| 虚拟 http(s) 源 | WebView 里给本地资源一个 https 源（如 `appassets.androidplatform.net`），以绕开 `file://` 对 ESM 的限制 |
