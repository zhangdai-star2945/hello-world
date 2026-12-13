#!/usr/bin/env node
/**
 * 定期购 · 组装交付文件夹「定期购」
 * ------------------------------------------------------------------
 * 用法：node tools/make-dist.mjs
 *
 * 只放**运行所需的核心文件**，不放开发/文档/测试等过程产物：
 *   定期购.exe        单文件程序（免安装 Node.js，由 build-exe.mjs 产出）
 *   启动定期购.bat    一键启动脚本（需要本机 Node.js）
 *   server.mjs          静态服务器（供 .bat 使用）
 *   index.html + src/   网页源码（供 .bat 使用；exe 不需要它们）
 *   使用说明.txt        面向最终用户的中文说明
 *
 * 不含：docs/（设计文档）、tools/（构建与测试脚本）、.git、test 套件等。
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 交付文件夹与 工程/ 同级（位于产品目录 产品/定期购/ 下）
const DIST = path.resolve(ROOT, '..', '交付');
const EXE_NAME = '定期购.exe';

/** 需要放进交付文件夹的核心文件（相对 ROOT） */
const CORE_FILES = ['index.html', 'server.mjs', '启动定期购.bat'];
const CORE_DIRS = ['src'];

const USAGE_TEXT = `定期购 · 使用说明
============================================================

【最简单的用法】
  双击  定期购.exe
  → 自动启动服务并打开浏览器（首次启动约需 0.5 秒解压，随后瞬时）
  → 关闭那个黑色控制台窗口即停止服务

【无需安装任何东西】
  定期购.exe 已内嵌全部组件（Node.js 运行时 + 网页源码，共 64 个内嵌资源），
  并已压缩瘦身：89.3 MB → 27.2 MB（约 70%），可单独复制到任何地方使用，U 盘也行。
  代价：启动时要先解压自身，首次就绪约 0.4–0.6 秒（未压缩版约 0.17 秒）。

【程序信息】
  产品名   定期购         文件版本 1.1.0
  右键 exe →「属性」→「详细信息」可以看到产品名、文件版本、版权与说明文字；
  文件管理器里显示的是它自带的日历图标（非 Node.js 默认图标）。

【备选启动方式（需要本机已安装 Node.js）】
  双击  启动定期购.bat

【本版本：定期购（双休购的分支）】
  在原有商城之上加了「定期采购」：
  · 定期采购任务：每周 / 每月 / 每隔 N 天 / 指定日期自动采购
  · 判定条件：到手价、库存到货、评分、评价数、距上次采购天数、距计划日天数
  · 触发动作：满足条件后「自动下单」或「生成待确认采购单」，并受预算与自动上限约束
  · 采购日历与执行记录：让采购有计划、可追溯
  · 时间推进模拟器：一键推进一天 / 一周 / 一月，看条件何时被触发
  原「双休购」的首页、分类、搜索、详情、购物车、订单、账号体系全部保留。

【用手机打开】
  手机与电脑连同一个 Wi-Fi，在手机浏览器访问窗口里显示的那个
  "LAN" 地址，例如：http://192.168.0.101:5173/
  （同一个网址在电脑上是顶部导航的多列布局，在手机上是底部标签栏布局）
  换端口启动：定期购.exe --port 8080

【演示账号】
  13800138000 / Sxg12345   资料已完善（含邮箱、密码提醒、2 条示例订单）
  13900139000 / Sxg12345   资料未完善（用于体验"首次登录强制完善资料"）

【定期购怎么演示（3 步）】
  1. 用 13800138000 登录 → 顶部导航点「定期购」
  2. 点「新建任务」：选商品 → 设周期（如每 3 天）→ 加一个条件
     （如「到手价 ≤ ¥xx」）→ 选「自动下单」或「待确认」→ 保存
  3. 回到「定期购」页，点「推进一天」反复几次：
     条件满足时就会自动生成订单或待确认采购单，日历与记录同步更新。

【验证码怎么填】
  本项目没有真实短信通道。点击"获取验证码"后，页面上会直接显示
  当前的 6 位验证码，照着填即可。

【常见问题】
  · 双击后杀毒软件报警：本程序用 UPX 做了体积压缩，部分杀毒软件对压缩壳敏感
    （UPX 是常见的误报来源）。确认来源可信后加信任即可；
    不放心可在源码目录重建未压缩版：node tools/build-exe.mjs --no-compress（89.3 MB）。
  · Windows 提示"已保护你的电脑"：点「更多信息」→「仍要运行」。
    原因：exe 未做数字签名（SEA 打包会令 Node 原有签名失效）。
  · 双击 exe 没反应、直接打开了网页：可能端口 5173 已被别的程序占用，
    exe 会认为"服务已在运行"并直接开浏览器。用 --port 换一个端口即可。
  · 数据保存在浏览器本地（localStorage），换浏览器或清缓存会回到初始演示数据。
  · 「定期购」的行情与时间推进是确定性模拟（用商品 id + 计划日算出来的），
    刷新页面结果不变；点「重置时钟」回到第 0 天，已生成的订单不会回滚。

【文件夹内容】
  定期购.exe          单文件程序（免安装，推荐，已压缩至 27.2 MB）
  启动定期购.bat      一键启动脚本（需已装 Node.js）
  server.mjs            静态服务器（供 .bat 使用）
  index.html / src/     网页源码（供 .bat 使用；exe 不需要它们）
  使用说明.txt          本文件
============================================================
`;

function log(msg) {
  console.log(msg);
}

function human(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

/**
 * 判断某个 exe 是否正在运行（用 Windows 的任务列表按路径匹配；失败一律按"未运行"处理）
 * 用途：交付夹里的 exe 在运行时，其**所在目录**会被锁住，清空目录会 EPERM/EBUSY，
 * 与其让构建失败，不如识别出来并走"保留旧版 + 产物落到 dist/"的路径。
 */
function isExeRunning(exePath) {
  if (!existsSync(exePath)) return false;
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -ExpandProperty Path",
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });
    const target = path.resolve(exePath).toLowerCase();
    return out.split(/\r?\n/).map((line) => line.trim().toLowerCase()).some((line) => line === target);
  } catch (error) {
    return false;
  }
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { recursive: true })) {
    const abs = path.join(dir, entry);
    if (statSync(abs).isFile()) total += statSync(abs).size;
  }
  return total;
}

/**
 * 把交付目录更新到最新源码
 * ------------------------------------------------------------------
 * Windows 的坑：交付夹里**正在运行的 exe** 会锁住「它所在的目录」，
 * 于是 `rmSync(DIST, {recursive})` 与 `renameSync(DIST, ...)` 都会以 EPERM/EBUSY 失败
 * （而且报错里的中文路径在 GBK 控制台是乱码，极难排查）。
 * 策略（按代价从低到高）：
 *   1) 能整体删除 → 最干净；
 *   2) 否则**逐项覆盖**：不可替换的文件（正在运行的 exe）跳过并记录，其余照常更新；
 *   3) 历史遗留的 .old-* 目录顺手清理，删不掉就留着。
 * 原则：构建不得因为"用户正开着程序"而失败，但也绝不静默地少更新东西。
 */
function resetDistFolder() {
  // 1) 清理历史遗留的 .old-* 目录（删不掉说明里面还有进程在跑，跳过即可）
  for (const entry of readdirSync(path.dirname(DIST), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith(path.basename(DIST) + '.old-')) continue;
    const stale = path.join(path.dirname(DIST), entry.name);
    try {
      rmSync(stale, { recursive: true, force: true });
      log('  - 已清理历史遗留目录 ' + entry.name);
    } catch (error) {
      /* 里面还有正在运行的进程，保留即可 */
    }
  }

  if (!existsSync(DIST)) {
    mkdirSync(DIST, { recursive: true });
    return { mode: 'fresh' };
  }

  // 2) 尝试整体删除
  try {
    rmSync(DIST, { recursive: true, force: true });
    mkdirSync(DIST, { recursive: true });
    return { mode: 'clean' };
  } catch (error) {
    /* 目录被占用，走逐项覆盖 */
  }

  // 3) 逐项覆盖：目标里正在运行的文件（exe）保留，其余全部换新
  log('  · 交付夹目录被占用（正在运行的程序锁住了它）→ 改为逐项覆盖更新');
  const locked = [];
  for (const entry of readdirSync(DIST)) {
    if (entry === EXE_NAME) continue; // exe 由 build-exe / 保留逻辑单独处理
    try {
      rmSync(path.join(DIST, entry), { recursive: true, force: true });
    } catch (error) {
      locked.push(entry);
    }
  }
  return { mode: 'overwrite', locked };
}

export function buildDist() {
  log('组装交付文件夹：' + DIST);

  // 防呆：下面会清空整个 DIST，路径写错就会删掉别的目录（双休购分支的血泪教训）
  if (path.basename(DIST) !== '交付' || path.basename(path.dirname(DIST)) !== '定期购') {
    throw new Error('拒绝执行：交付目录应为 产品/定期购/交付，实际为 ' + DIST);
  }

  // 先把已构建的 exe 暂存出来：清空目录时会连同它一起删掉，
  // 而 exe 体积大且重建耗时，不能因为"重新组装核心文件"就丢了。
  // 注意：正在运行的 exe 也能被重命名/移动（同卷内只改目录项），但**它所在的目录**仍被锁住。
  const exeInDist = path.join(DIST, EXE_NAME);
  const stashDir = path.join(ROOT, '.build');
  const stashExe = path.join(stashDir, '_preserve-' + EXE_NAME);
  const exeInUse = isExeRunning(exeInDist);
  let preserved = false;
  if (existsSync(exeInDist) && !exeInUse) {
    mkdirSync(stashDir, { recursive: true });
    rmSync(stashExe, { force: true });
    try {
      renameSync(exeInDist, stashExe);
      preserved = true;
    } catch (error) {
      log('  ! 已有 exe 移动失败：' + (error && error.message ? error.message : String(error)));
    }
  } else if (exeInUse) {
    log('  · 交付夹里的 ' + EXE_NAME + ' 正在运行：本次不动它，构建产物写到 dist/ 供替换。');
  }

  const reset = resetDistFolder();

  // 1) 核心文件
  for (const rel of CORE_FILES) {
    const from = path.join(ROOT, rel);
    if (!existsSync(from)) throw new Error('缺少核心文件：' + rel);
    copyFileSync(from, path.join(DIST, path.basename(rel)));
    log('  + ' + rel);
  }

  // 2) 目录
  for (const rel of CORE_DIRS) {
    const from = path.join(ROOT, rel);
    if (!existsSync(from)) throw new Error('缺少核心目录：' + rel);
    cpSync(from, path.join(DIST, rel), { recursive: true });
    log('  + ' + rel + '/  (' + dirSize(from) + ' 字节)');
  }

  // 3) exe：优先用构建产物 dist/，其次保留原交付夹里的
  const exeSrc = path.join(ROOT, 'dist', EXE_NAME);
  if (existsSync(exeSrc)) {
    // 正在运行的 exe 不能覆盖，但**可以重命名**（Windows 只锁内容不锁目录项），
    // 于是先把它改名为 .old-* 让位，再把新产物写进原路径 —— 运行中的实例不受影响。
    if (existsSync(exeInDist)) {
      try {
        rmSync(exeInDist, { force: true });
      } catch (error) {
        const retired = exeInDist + '.old-' + new Date().toISOString().replace(/[:.]/g, '-');
        try {
          renameSync(exeInDist, retired);
          log('  · 旧 ' + EXE_NAME + ' 正在运行：已改名为 ' + path.basename(retired) + '（运行中的实例不受影响）');
        } catch (renameError) {
          log('  ! 旧 ' + EXE_NAME + ' 既不能删除也不能重命名，保留旧版；新产物在 dist/' + EXE_NAME);
          log('    处理：关闭该程序后重跑本脚本。');
          writeUsageAndReport();
          return DIST;
        }
      }
    }
    copyFileSync(exeSrc, exeInDist);
    log('  + ' + EXE_NAME + '  (' + human(statSync(exeInDist).size) + '，来自 dist/)');
  } else if (preserved) {
    renameSync(stashExe, exeInDist);
    log('  = ' + EXE_NAME + '  (' + human(statSync(exeInDist).size) + '，已保留)');
  } else {
    log('  ! 未找到已构建的 exe —— 文件夹仍可用 .bat 模式启动');
    log('    如需 exe，请运行：node tools/build-exe.mjs');
  }

  writeUsageAndReport();
  return DIST;
}

/** 写用户说明并汇报交付夹体量（供正常结束与提前返回两条路径共用） */
function writeUsageAndReport() {
  // 用户说明（UTF-8 BOM，保证旧版记事本也能正确显示中文）
  const usagePath = path.join(DIST, '使用说明.txt');
  writeFileSync(usagePath, '\ufeff' + USAGE_TEXT, 'utf8');
  log('  + 使用说明.txt');

  const size = dirSize(DIST);
  log('');
  log('完成：' + DIST);
  log('  文件数：' + readdirSync(DIST, { recursive: true }).filter((e) => statSync(path.join(DIST, e)).isFile()).length);
  log('  总大小：' + human(size));
  return DIST;
}

// 直接运行本文件时执行组装
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  buildDist();
}
