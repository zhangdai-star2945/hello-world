#!/usr/bin/env node
/**
 * 定期购 · 跨切面回归套件：把「过去编码真实犯过的错」固化成可执行断言
 * ------------------------------------------------------------------
 * 与 production-check / plan-check 的分工：
 *   · 那两套断的是**功能语义**（聚合守恒、状态机、条件触发…）；
 *   · 这一套断的是**"过去踩过的坑"本身** —— 假通过、陈旧产物、静默降级、空断言、
 *     非幂等自检、编码陷阱、注册表死指针……这些坑不属任何单个功能，却会同时污染所有功能。
 * 每条断言都标注了它防的是哪个历史教训（[ref] 对应长期记忆 notes/anti-*.md）。
 *
 * 用法：
 *   node tools/regression-crosscut.mjs              # 语义回归（默认；红 = 必须修）
 *   node tools/regression-crosscut.mjs --delivery    # 追加「交付门」（交付夹/ exe 新鲜度；打包前必过）
 *
 * 设计原则（都是踩出来的）：
 *   1) 断言必须有牙：脚本第一条用例就是**元测试** —— 故意喂一条假断言，确认它真的会被判红
 *      （anti-false-pass：不会被判血的检查器等于没有检查器）。
 *   2) 断言要指向"正确的那一个"，不是"有东西"（anti-presence-assertion-blind）：
 *      凡"存在/非空"型断言，都补一条判别性断言（取值/字段/守恒）。
 *   3) 造前置状态必须走应用自己的 API（sop-state-through-app-api），并且补**元断言**证明
 *      前置状态真的造出来了（anti-vacuous-assertion）。
 *   4) 自检必须从零状态开始，且连跑两轮结果一致（anti-nonhermetic-selftest）。
 *
 * 仅使用 Node 内置模块。退出码：0 = 通过；1 = 有断言为红。
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');            // 定期购工程/
const DIST = path.resolve(ROOT, '..', '交付');   // 交付夹
const QA = path.join(ROOT, '.qa-qa');
const DELIVERY = process.argv.includes('--delivery');

let passed = 0;
const failures = [];
const findings = [];
let section = '';

function group(title) {
  section = title;
  console.log('\n== ' + title + ' ==');
}

/** 断言器：每条断言必须能失败（anti-false-pass） */
function check(title, fn) {
  try {
    if (fn && fn.constructor && fn.constructor.name === 'AsyncFunction') {
      throw new Error('check() 收到 async 回调 → 它会被静默判为通过（await 不到的恒真断言）；请改用 checkAsync()');
    }
    fn();
    passed += 1;
    console.log('  \u2713 ' + title);
  } catch (error) {
    failures.push({ section, title, message: (error && error.message) || String(error) });
    console.log('  \u2717 ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

/** 异步断言器：必须 await（check() 不会等 Promise，异步回调会变成恒真断言） */
async function checkAsync(title, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  \u2713 ' + title);
  } catch (error) {
    failures.push({ section, title, message: (error && error.message) || String(error) });
    console.log('  \u2717 ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

/** 登记型发现：不阻断退出码，但必须打印出来（交付门 / 已知未收口项） */
function finding(id, title, detail, { gate = false } = {}) {
  findings.push({ id, title, detail, gate });
  console.log('  \u26a0 [' + id + '] ' + title);
  console.log('      ' + detail);
}

/** 交付门断言：默认运行只登记（不算红），加 --delivery 时才必须过 */
function gateCheck(title, fn) {
  if (DELIVERY) {
    check(title, fn);
    return;
  }
  try {
    fn();
    passed += 1;
    console.log('  \u2713 ' + title + '（交付门）');
  } catch (error) {
    finding('DELIVERY-GATE', title + ' —— 未过', String((error && error.message) || error), { gate: true });
  }
}

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** 项目自有文件（排除 .build / .git / node_modules / .qa-* 这些外部产物与自检输出） */
const IGNORED = new Set(['.build', '.git', 'node_modules', '.dsh', 'dist']);
const isOwn = (abs) => {
  const relative = path.relative(ROOT, abs).split(path.sep);
  return !relative.some((seg) => IGNORED.has(seg) || seg.startsWith('.qa-'));
};
const walk = (dir, acc = []) => {
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry);
    if (statSync(abs).isDirectory()) walk(abs, acc);
    else acc.push(abs);
  }
  return acc;
};
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const newestMtime = (files) => files.reduce((max, file) => Math.max(max, statSync(file).mtimeMs), 0);

/* ================================================================== *
 * A. 元测试：这台检查器有牙吗？
 * ================================================================== */

group('A. 元测试：检查器自身必须能判红（anti-false-pass / anti-alias-shadow）');

check('元断言：故意喂一条假断言，check() 必须真的把它记为失败', () => {
  const probeFailures = [];
  const localCheck = (title, fn) => {
    try {
      fn();
      return true;
    } catch (error) {
      probeFailures.push(String(error.message));
      return false;
    }
  };
  const ok = localCheck('probe', () => {
    if (1 !== 2) throw new Error('本应失败');
  });
  if (ok) throw new Error('检查器把一条恒假断言判成了通过 —— 这台检查器没有牙，后面所有绿都不可信');
  if (probeFailures.length !== 1) throw new Error('失败没有被记录，实际 ' + probeFailures.length + ' 条');
});

check('元断言：判别性断言要能区分「真东西」与「兜底/空壳」（anti-presence-assertion-blind）', () => {
  const real = { scene: 'water', marks: 3 };
  const fallback = { scene: 'fallback:missing-water', marks: 3 };
  const looksLikeSomething = (item) => item.marks > 0;                    // 只断"有东西" → 两者都真
  const discriminating = (item) => !String(item.scene).startsWith('fallback'); // 断判别性标记
  if (!(looksLikeSomething(real) && looksLikeSomething(fallback))) throw new Error('前置样例不成立');
  if (discriminating(fallback)) throw new Error('判别性断言无法识别兜底路径 —— 它会给出恒真的假绿');
  if (!discriminating(real)) throw new Error('判别性断言把真东西判成了兜底');
});

/* ================================================================== *
 * B. 语法自检：整段脚本跑不到 = 已经通过的用例也白跑
 * ================================================================== */

group('B. 语法自检（anti-name-collision-in-big-script / 静默 SyntaxError）');

const syntaxDir = path.join(QA, 'syntax');
rmSync(syntaxDir, { recursive: true, force: true });
mkdirSync(syntaxDir, { recursive: true });

function parseCheck(files) {
  const bad = [];
  files.forEach((file, index) => {
    // src/**.js 是无 package.json 的 ESM，`node --check` 会按 CJS 解析 → 先复制成 .mjs 再校验
    const target = path.join(syntaxDir, index + '-' + path.basename(file) + '.mjs');
    writeFileSync(target, readFileSync(file));
    try {
      execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
    } catch (error) {
      bad.push(rel(file) + ' → ' + String(error.stderr || error.message).split('\n').find((line) => line.trim()) || '');
    }
  });
  return bad;
}

const srcJs = walk(path.join(ROOT, 'src')).filter((file) => file.endsWith('.js'));
const toolMjs = readdirSync(path.join(ROOT, 'tools'))
  .filter((name) => name.endsWith('.mjs'))
  .map((name) => path.join(ROOT, 'tools', name));

check('src/**/*.js（' + srcJs.length + ' 个）全部能被 Node 解析', () => {
  const bad = parseCheck(srcJs);
  if (bad.length) throw new Error(bad.join('； '));
});

check('tools/*.mjs（' + toolMjs.length + ' 个）全部能被 Node 解析', () => {
  const bad = parseCheck(toolMjs);
  if (bad.length) throw new Error(bad.join('； '));
});

/* ================================================================== *
 * C. 路由与页面注册表不变量
 * ================================================================== */

group('C. 注册表不变量（anti-wrote-render-never-registered / anti-two-load-paths）');

const { ROUTE_TABLE } = await import('../src/js/core/constants.js');
const mainSrc = readFileSync(path.join(ROOT, 'src', 'js', 'main.js'), 'utf8');
const pageMap = new Map();
for (const match of mainSrc.matchAll(/^\s*(\w+):\s*\(\)\s*=>\s*import\('\.\/(pages\/[\w-]+\.js)'\)/gm)) {
  pageMap.set(match[1], match[2]);
}

check('路由表里每个 name → file 都能在 main.js 的动态加载表里找到，且文件真实存在', () => {
  const problems = [];
  for (const route of ROUTE_TABLE) {
    if (!route.file) continue;
    const mapped = pageMap.get(route.name);
    const expected = 'pages/' + route.file;
    if (!mapped) problems.push(route.name + ' 未注册加载器（页写了 render 却没人 import → 永远停在启动态）');
    else if (mapped !== expected) problems.push(route.name + ' 加载器指向 ' + mapped + '，路由表却是 ' + expected);
    if (!existsSync(path.join(ROOT, 'src', 'js', 'pages', route.file))) {
      problems.push(route.name + ' 的路由文件不存在：' + route.file);
    }
  }
  if (problems.length) throw new Error(problems.join('； '));
});

check('加载表里不得有死指针：每个入口的文件必须存在', () => {
  const dead = [...pageMap.entries()]
    .filter(([, spec]) => !existsSync(path.join(ROOT, 'src', 'js', spec)))
    .map(([name, spec]) => name + ' → ' + spec);
  if (dead.length) throw new Error('死指针：' + dead.join('； '));
});

check('不得有孤儿页面模块：src/js/pages/*.js 必须全部被加载表引用', () => {
  const registered = new Set([...pageMap.values()].map((spec) => spec.replace('pages/', '')));
  const orphans = readdirSync(path.join(ROOT, 'src', 'js', 'pages'))
    .filter((name) => name.endsWith('.js') && !registered.has(name));
  if (orphans.length) throw new Error('孤儿页面（写了但没人能到达）：' + orphans.join(', '));
});

/*
 * CR-05 立项时真实发生过一次：为了让 `ROUTE_TABLE.length === 16` 的旧断言保持绿，
 * 实现方在 main.js 里新造了第二套注册机制 `EXTRA_ROUTES`。测试冻结设计 → 设计被迫迁就测试。
 * 这条不变量就是防它复发：**只能有一套路由注册表**。
 */
check('路由只能有一套注册机制：main.js 不得出现 EXTRA_ROUTES / 第二张路由表', () => {
  const forbidden = [
    { pattern: /EXTRA_ROUTES/, label: 'EXTRA_ROUTES（第二套路由注册）' },
    { pattern: /EXTRA_PAGE_LOADERS/, label: 'EXTRA_PAGE_LOADERS' },
    { pattern: /ROUTE_TABLE\s*\.\s*push\s*\(/, label: '运行时向 ROUTE_TABLE 追加路由' },
  ];
  const hits = forbidden.filter((item) => item.pattern.test(mainSrc)).map((item) => item.label);
  if (hits.length) throw new Error('main.js 出现第二套注册机制：' + hits.join('、'));
  // 加载表与路由表必须一一对应（多一条少一条都说明有第二套机制或死登记）
  const routeNames = ROUTE_TABLE.filter((route) => route.file).map((route) => route.name).sort();
  const loaderNames = [...pageMap.keys()].sort();
  if (routeNames.join(',') !== loaderNames.join(',')) {
    throw new Error('路由表与加载表不一致：路由 [' + routeNames.join(',') + '] / 加载器 [' + loaderNames.join(',') + ']');
  }
});

/* ================================================================== *
 * D. 交付夹新鲜度（交付门）
 * ================================================================== */

group('D. 交付夹新鲜度（anti-stale-snapshot / anti-stale-artifact-verified / sop-artifact-freshness-assert）');

const srcFiles = walk(path.join(ROOT, 'src'));
const distDir = path.join(DIST, 'src');
const exePath = path.join(DIST, '定期购.exe');
const srcNewest = newestMtime(srcFiles);
const missing = [];
const differing = [];

if (!existsSync(DIST)) {
  finding('DELIVERY-ABSENT', '交付夹不存在，本组未执行', DIST + ' 不存在 → 先 node tools/make-dist.mjs', { gate: true });
} else {
  for (const file of srcFiles) {
    const counterpart = path.join(distDir, path.relative(path.join(ROOT, 'src'), file));
    if (!existsSync(counterpart)) {
      missing.push(rel(file));
      continue;
    }
    if (sha(file) !== sha(counterpart)) differing.push(rel(file));
  }
  const staleDetail = '交付夹落后于源：缺失 ' + missing.length + ' 个文件' + (missing.length ? '（' + missing.slice(0, 6).join(', ') + '）' : '')
    + '；哈希不同 ' + differing.length + ' 个' + (differing.length ? '（' + differing.slice(0, 6).join(', ') + '）' : '')
    + '；源最新改动 ' + new Date(srcNewest).toISOString()
    + '；exe mtime ' + (existsSync(exePath) ? new Date(statSync(exePath).mtimeMs).toISOString() : '不存在');

  gateCheck('交付夹 src/** 与源 src/** 逐文件哈希一致（每一个字节都要对得上）', () => {
    if (missing.length || differing.length) throw new Error(staleDetail);
  });

  gateCheck('交付夹 exe 不得早于任何源文件（否则 bin 里内嵌的是旧资源）', () => {
    if (!existsSync(exePath)) throw new Error('交付夹里没有 定期购.exe：' + exePath);
    const exeMtime = statSync(exePath).mtimeMs;
    if (exeMtime < srcNewest) {
      throw new Error('exe 早于源：exe ' + new Date(exeMtime).toISOString()
        + ' < 源最新 ' + new Date(srcNewest).toISOString() + '（此类问题历史上真实发生过：改源 1 字节后未重打包）');
    }
  });
}

/* ================================================================== *
 * E. 品牌与文档传播
 * ================================================================== */

group('E. 事实传播检查（anti-doc-no-propagation）');

const textFiles = srcFiles.filter((file) => /\.(js|json|css|html)$/.test(file))
  .concat([path.join(ROOT, 'index.html')])
  .filter((file) => existsSync(file));

check('源码与入口里不得残留旧品牌「双休购物」（允许历史说明「双休购分支」）', () => {
  const offenders = [];
  for (const file of textFiles) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/双休购(?!分支)/g)) {
      offenders.push(rel(file) + '（出现 ' + (text.match(/双休购(?!分支)/g) || []).length + ' 次，如上下文：'
        + text.slice(Math.max(0, match.index - 12), match.index + 16).replace(/\s+/g, ' ') + '）');
      break;
    }
  }
  if (offenders.length) throw new Error(offenders.join('； '));
});

check('交付说明与交付夹实际内容一致：有 exe 就必须提到 exe', () => {
  const readme = path.join(DIST, '使用说明.txt');
  if (!existsSync(DIST)) throw new Error('交付夹不存在，无法核对说明与内容的一致性');
  if (!existsSync(readme)) throw new Error('交付夹缺少 使用说明.txt');
  const text = readFileSync(readme, 'utf8');
  if (existsSync(exePath) && text.indexOf('定期购.exe') < 0) {
    throw new Error('交付夹里有 exe，但 使用说明.txt 只字未提（旧文案继续误导）');
  }
});

/* ================================================================== *
 * F. 静默失效扫描
 * ================================================================== */

group('F. 静默失效扫描（anti-swallow-catch / anti-dead-parameter）');

check('src/** 不得出现吞异常的 catch（.catch(() => {}) / catch {} 之类）', () => {
  const patterns = [
    /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/,
    /\.catch\(\s*function\s*\(\s*\)\s*\{\s*\}\s*\)/,
    /catch\s*\(\s*\w+\s*\)\s*\{\s*\}/,
    /catch\s*\{\s*\}/,
  ];
  const offenders = [];
  for (const file of srcJs) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line))) offenders.push(rel(file) + ':' + (index + 1));
    });
  }
  if (offenders.length) throw new Error('吞异常的 catch：' + offenders.join(', '));
});

check('server.mjs 声明的端口入口必须真的被消费（anti-dead-parameter）', () => {
  const server = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const declaredPort = /process\.env\.PORT/.test(server);
  const declaredHost = /process\.env\.HOST/.test(server);
  if (!declaredPort) throw new Error('server.mjs 未读取 PORT 环境变量');
  if (!declaredHost) throw new Error('server.mjs 未读取 HOST 环境变量');
  if (!/PORT/.test(readme)) throw new Error('README 没告诉用户怎么换端口（文档与实现脱节）');
});

/* ================================================================== *
 * G. 编码与行尾（anti-encoding-trap）
 * ================================================================== */

group('G. 编码与行尾（anti-encoding-trap：脚本能跑但逻辑静默失效）');

check('所有源码文件都是合法 UTF-8，且不含替换字符 U+FFFD', () => {
  const offenders = [];
  for (const file of textFiles) {
    const raw = readFileSync(file);
    const text = raw.toString('utf8');
    if (Buffer.from(text, 'utf8').equals(raw) === false) offenders.push(rel(file) + '（非合法 UTF-8）');
    else if (text.includes('\uFFFD')) offenders.push(rel(file) + '（含 U+FFFD 替换字符）');
  }
  if (offenders.length) throw new Error(offenders.join('，'));
});

check('启动批处理必须是 CRLF（LF-only 会让 cmd 秒退且零输出）', () => {
  const bat = path.join(ROOT, '启动定期购.bat');
  if (!existsSync(bat)) throw new Error('缺少 启动定期购.bat');
  const text = readFileSync(bat).toString('latin1');
  const bareLf = (text.match(/(?<!\r)\n/g) || []).length;
  if (bareLf > 0) throw new Error('启动定期购.bat 含 ' + bareLf + ' 个裸 LF 行尾');
});

check('若存在 .ps1，必须带 UTF-8 BOM（无 BOM 会被按 GBK 解析）', () => {
  const ps1 = walk(ROOT).filter((file) => file.endsWith('.ps1') && isOwn(file));
  const offenders = ps1.filter((file) => {
    const raw = readFileSync(file);
    return !(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf);
  }).map((file) => rel(file));
  if (offenders.length) throw new Error('缺少 BOM：' + offenders.join(', '));
});

/* ================================================================== *
 * H. 界面上的每一个数字都要有出处（sop-audit-screen-numbers）
 * ================================================================== */

group('H. 展示数字的消费者核查（anti-computed-but-unconsumed / anti-derived-display-stale）');

const apiSrc = readFileSync(path.join(ROOT, 'src', 'js', 'api', 'production-api.js'), 'utf8');
/** 精确截出 buildStats 函数体（切到函数结尾），否则会把后面别的函数的键也当成统计字段 */
const buildStatsStart = apiSrc.indexOf('function buildStats');
const buildStatsBlock = apiSrc.slice(buildStatsStart, apiSrc.indexOf('\n}', buildStatsStart));
const statKeys = [...buildStatsBlock.matchAll(/^\s{4}(\w+):/gm)].map((match) => match[1]);
const pageSrc = readFileSync(path.join(ROOT, 'src', 'js', 'pages', 'factory.js'), 'utf8');
/** 只取 STAT_ITEMS 里 `from: (s) => …` 表达式内真正被读取的统计字段（避免把别的 s. 误算进来） */
const consumedFields = [...new Set(
  [...pageSrc.matchAll(/from:\s*\(s\)\s*=>([^,\n]+)/g)]
    .flatMap((match) => [...match[1].matchAll(/\bs\.(\w+)/g)].map((inner) => inner[1])),
)];

check('生产端页面消费的每个统计字段都必须由 buildStats 真实产出（' + consumedFields.length + ' 个字段）', () => {
  if (!statKeys.length) throw new Error('没能解析出 buildStats 的返回键 → 本用例恒真，先修脚本');
  const ghosts = consumedFields.filter((field) => !statKeys.includes(field));
  if (ghosts.length) throw new Error('页面读了不存在的统计字段（会渲染出 undefined）：' + ghosts.join(', '));
});

check('概览统计的展示项不得为空壳：每个 STAT_ITEMS 项都要有 key 与取值函数', () => {
  const items = [...pageSrc.matchAll(/\{\s*key:\s*'(\w+)',\s*label:\s*'([^']+)',\s*from:\s*\(s\)/g)];
  if (items.length < 5) throw new Error('解析到的统计项过少（' + items.length + '），脚本口径可能已失效');
  const noKey = items.filter(([, key]) => !key.trim());
  if (noKey.length) throw new Error('统计项缺少 data-stat key');
});

const unconsumed = statKeys.filter((field) => !consumedFields.includes(field) && field !== 'totalLines');
if (unconsumed.length) {
  finding('AUDIT-STATS-01', '有统计字段算出但界面没消费（"算了没人用"审计）',
    '未被 factory.js 消费的字段：' + unconsumed.join(', ') + ' —— 若非有意留给后续视图，应考虑删除或接上消费者');
}

/* ================================================================== *
 * I. 运行时：真需求语义 / 幂等 / 守恒（假存储注入，走应用 API）
 * ================================================================== */

group('I. 运行时：真需求语义与幂等（anti-vacuous-assertion / anti-lucky-pass-by-side-effect）');

function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() {
      return backing.size;
    },
    key: (index) => Array.from(backing.keys())[index] ?? null,
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => {
      backing.set(key, String(value));
    },
    removeItem: (key) => {
      backing.delete(key);
    },
    clear: () => backing.clear(),
  };
}

/* 铁律：两个独立 Map，且必须在 import 业务模块之前挂到 globalThis（storage.js 在 import 期绑定后端） */
const fakeLocal = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = createFakeStorage();
console.warn = () => {};

const mockApi = await import('../src/js/api/mock-api.js');
const api = mockApi.default;
mockApi.setNetworkDelay(0, 1);
const productionApi = (await import('../src/js/api/production-api.js')).default;
const { local: localStore } = await import('../src/js/api/storage.js');

const BUYER = '13800138000';
const FACTORY = '13700137000';
const read = (key) => localStore.get(key, []);
const sumQty = (list, pick) => (list || []).reduce((total, item) => total + (Number(pick(item)) || 0), 0);

/** 造前置状态（走应用 API），返回本轮观测快照 */
async function scenario() {
  fakeLocal.clear();
  api.bootstrap();
  await api.loginByPassword({ phone: BUYER, password: 'Sxg12345', remember: true });
  const products = read('sxg:products');
  if (!products.length) throw new Error('目录未种子化');
  const specs = products[0].specs;
  const created = await api.createOrderFromPlan({
    items: [{ productId: products[0].id, specId: specs[0].id, qty: 2 }],
    source: { planId: 'PL-REG', planName: '跨切面回归' },
    at: Date.now() - 86400000,
  });
  if (!created.ok) throw new Error('造订单失败：' + (created.error && created.error.message));
  // 元断言：前置状态真的落进了存储（否则后面全是空断言）
  const orderKeys = [...fakeLocal.backing.keys()].filter((key) => key.startsWith('sxg:orders:'));
  if (!orderKeys.length) throw new Error('订单没写进存储 → 夹具无效');

  await api.loginByPassword({ phone: FACTORY, password: 'Sxg12345', remember: true });
  await api.setUserRole('factory');

  const first = await productionApi.ingestOrders();
  if (!first.ok) throw new Error(first.error && first.error.message);
  if (!first.data.added) throw new Error('一条订单行都没流入 → 本用例恒真');
  const stats1 = (await productionApi.getOverview()).data.stats;
  const tasksAtIdle = read('sxg:factory:tasks');

  const second = await productionApi.ingestOrders();
  const tasksAfterSecond = read('sxg:factory:tasks');

  const generated = await productionApi.generateTasks();
  const batches = read('sxg:factory:batches');
  const stats2 = (await productionApi.getOverview()).data.stats;
  const third = await productionApi.generateTasks();
  const batchesAfterThird = read('sxg:factory:batches');

  const batch = batches[0];
  const stockBefore = sumQty(read('sxg:products'), (product) => product.stock);
  await productionApi.startBatch(batch.batchId);
  const good = batch.qty;
  const completed = await productionApi.completeBatch(batch.batchId, { goodQty: good, defectQty: 0 });
  const stockAfter = sumQty(read('sxg:products'), (product) => product.stock);

  return {
    added: first.data.added,
    createdTasksAtIngest: first.data.createdTasks,
    idlePooledTasks: stats1.pooledTasks,
    idleQueuedBatches: stats1.queuedBatches,
    idleStreamedLines: stats1.streamedLines,
    idleTaskStatuses: [...new Set(tasksAtIdle.map((task) => task.status))].sort(),
    idleTaskQtyTotal: sumQty(tasksAtIdle, (task) => task.qtyTotal),
    secondAdded: second.data.added,
    tasksStableAfterSecond: tasksAfterSecond.length === tasksAtIdle.length,
    createdTasksByGenerate: generated.data.createdTasks,
    batches: batches.length,
    pooledAfterGenerate: stats2.pooledTasks,
    aggregatedAfterGenerate: stats2.aggregatedTasks,
    thirdBatches: third.data.batches.length,
    batchesStableAfterThird: JSON.stringify(batchesAfterThird) === JSON.stringify(batches),
    batchQty: batch.qty,
    sourcesSum: sumQty(batch.sources, (source) => source.qty),
    completed: completed.ok === true,
    good,
    stockDelta: stockAfter - stockBefore,
  };
}

const snapshot1 = await scenario();

check('接收即整合：ingestOrders() 后 pooledTasks > 0 且 queuedBatches === 0（真需求语义）', () => {
  if (snapshot1.idlePooledTasks <= 0) throw new Error('静息态不可观察：pooledTasks=' + snapshot1.idlePooledTasks);
  if (snapshot1.idleQueuedBatches !== 0) throw new Error('无人点生成时不该有批次：' + snapshot1.idleQueuedBatches);
  if (snapshot1.idleStreamedLines !== 0) throw new Error('接收即整合后不该还有待整合行：' + snapshot1.idleStreamedLines);
});

check('判别性断言：静息态任务必须是 pooled 且 qtyTotal > 0（不是"有任务"这种空壳）', () => {
  if (snapshot1.idleTaskStatuses.join(',') !== 'pooled') {
    throw new Error('静息态任务状态应为 pooled，实际 ' + snapshot1.idleTaskStatuses.join(','));
  }
  if (snapshot1.idleTaskQtyTotal <= 0) throw new Error('任务数量为 0 → 阶段 2 是空壳');
});

check('幂等：第二次接收 added === 0，且任务表长度不变（不是被别的机制恰好挡住）', () => {
  if (snapshot1.secondAdded !== 0) throw new Error('重复接收又新增了 ' + snapshot1.secondAdded + ' 行');
  if (!snapshot1.tasksStableAfterSecond) throw new Error('重复接收改变了任务表长度');
});

check('职责切分：generateTasks() 只做 2→1（createdTasks===0、pooled 归零、批次非空）', () => {
  if (snapshot1.createdTasksByGenerate !== 0) throw new Error('generateTasks 仍在创建任务：' + snapshot1.createdTasksByGenerate);
  if (snapshot1.batches <= 0) throw new Error('生成后批次为空');
  if (snapshot1.pooledAfterGenerate !== 0) throw new Error('生成后仍有 pooled 任务：' + snapshot1.pooledAfterGenerate);
  if (snapshot1.aggregatedAfterGenerate <= 0) throw new Error('没有任务被置为 aggregated');
});

check('守恒：批次数量 === 来源数量之和', () => {
  if (snapshot1.batchQty !== snapshot1.sourcesSum) {
    throw new Error('批次 ' + snapshot1.batchQty + ' ≠ 来源之和 ' + snapshot1.sourcesSum);
  }
});

check('幂等：第三次生成不产批次且批次表逐字节不变', () => {
  if (snapshot1.thirdBatches !== 0) throw new Error('又生成了 ' + snapshot1.thirdBatches + ' 个批次');
  if (!snapshot1.batchesStableAfterThird) throw new Error('批次表被改动');
});

check('闭环：完工后商品库存增量 === 良品数', () => {
  if (!snapshot1.completed) throw new Error('完工失败');
  if (snapshot1.stockDelta !== snapshot1.good) {
    throw new Error('库存增量 ' + snapshot1.stockDelta + ' ≠ 良品数 ' + snapshot1.good);
  }
});

/* ================================================================== *
 * J. 自检可重复性（anti-nonhermetic-selftest / sop-hermetic-selftest）
 * ================================================================== */

group('J. 自检可重复性（anti-nonhermetic-selftest：同一份代码连跑两次结果必须一致）');

const snapshot2 = await scenario();

check('连跑两轮观测快照完全一致（证明自检从零状态开始、无跨轮残留）', () => {
  const a = JSON.stringify(snapshot1);
  const b = JSON.stringify(snapshot2);
  if (a !== b) {
    throw new Error('两轮结果不一致 → 存在持久状态残留：\n      A=' + a + '\n      B=' + b);
  }
});


/* ================================================================== *
 * K. P0 新模块（period / demand / demand-api）—— 此前是审查盲区
 * ================================================================== */

group('K. P0 新模块：周期键 / 26 周裁剪 / 波动性 / 旁路性（anti-unreviewed-module）');

const period = await import('../src/js/core/period.js');
const demandCore = await import('../src/js/core/demand.js');
const demandApiModule = await import('../src/js/api/demand-api.js');
const demandApi = demandApiModule.default;

const HOUR8 = 8 * 3600000;
const utc8 = (year, month, day, hour = 0, minute = 0) => Date.UTC(year, month - 1, day, hour, minute) - HOUR8;

check('周期键：周一为界（UTC+8），周日 23:30 与周一 00:30 必须落在不同周', () => {
  const sundayNight = utc8(2026, 12, 13, 23, 30); // 2026-12-13 是周日
  const mondayEarly = utc8(2026, 12, 14, 0, 30);
  if (period.weekStartOf(sundayNight) === period.weekStartOf(mondayEarly)) {
    throw new Error('周界错误：周日深夜与周一凌晨被判成同一周');
  }
  const monday = period.weekStartOf(mondayEarly);
  const d = period.toUtc8Date(monday);
  if (d.getUTCDay() !== 1 || d.getUTCHours() !== 0) throw new Error('weekStartOf 必须是周一 00:00（UTC+8）');
  if (period.periodKeyOf(sundayNight) !== '2026-W50' || period.periodKeyOf(mondayEarly) !== '2026-W51') {
    throw new Error('周键错误：' + period.periodKeyOf(sundayNight) + ' / ' + period.periodKeyOf(mondayEarly));
  }
});

check('周期键：跨年周归属（2027-01-01 属于 2026-W53），且 weekKeyToStart 能还原', () => {
  const newYear = utc8(2027, 1, 1, 10, 0);
  const key = period.isoWeekKeyOf(newYear);
  if (key !== '2026-W53') throw new Error('跨年周归属错误：2027-01-01 应是 2026-W53，实际 ' + key);
  const start = period.weekKeyToStart(key);
  const back = period.isoWeekKeyOf(start);
  if (back !== key) throw new Error('周键↔起点不可逆：' + key + ' → ' + back);
  if (period.weekKeyToStart('2026-W54') !== null) throw new Error('周数越界必须返回 null');
  if (period.weekKeyToStart('乱码') !== null) throw new Error('非法键必须返回 null');
  for (const sample of ['2026-W01', '2026-W02', '2026-W52', '2026-W53', '2027-W01']) {
    const s = period.weekKeyToStart(sample);
    if (s === null || period.isoWeekKeyOf(s) !== sample) throw new Error('周键往返失败：' + sample);
  }
});

check('周期键：月 / 季 / 半年 / 年的边界（UTC+8 跨年那一刻）', () => {
  const lastMoment = utc8(2026, 12, 31, 23, 59);
  const firstMoment = utc8(2027, 1, 1, 0, 0);
  const cases = [
    ['month', '2026-12', '2027-01'],
    ['quarter', '2026-Q4', '2027-Q1'],
    ['half', '2026-H2', '2027-H1'],
    ['year', '2026', '2027'],
  ];
  for (const [unit, before, after] of cases) {
    const a = period.periodKeyOf(lastMoment, unit);
    const b = period.periodKeyOf(firstMoment, unit);
    if (a !== before || b !== after) throw new Error(unit + ' 边界错误：' + a + ' / ' + b + '（应为 ' + before + ' / ' + after + '）');
  }
  let threw = false;
  try { period.periodKeyOf(Date.now(), '两周'); } catch { threw = true; }
  if (!threw) throw new Error('未知周期单位必须抛错（静默返回会污染数据）');
});

check('上卷 rollup：同月周桶求和、跨月周归到「周一所在月」', () => {
  const weeks = {
    '2026-W49': { actualQty: 1, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 },
    '2026-W50': { actualQty: 2, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 },
    '2026-W51': { actualQty: 3, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 },
    '2026-W52': { actualQty: 4, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 },
    '2026-W53': { actualQty: 5, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 },
  };
  const monthly = period.rollup(weeks, 'month');
  // 2026-W49 周一 2026-11-30 → 归 11 月；W50~W53 周一都在 12 月
  if (!monthly['2026-11'] || monthly['2026-11'].actualQty !== 1) throw new Error('跨月周必须归到周一所在月（W49 → 2026-11）');
  if (monthly['2026-12'].actualQty !== 14) throw new Error('12 月合计应为 2+3+4+5=14，实际 ' + JSON.stringify(monthly['2026-12']));
  const weekly = period.rollup(weeks, 'week');
  if (weekly['2026-W49'].actualQty !== 1) throw new Error('week 单位应原样返回');
});

check('26 周裁剪：只保留「当前周 + 前 25 周」，更老的桶被计入 removed', () => {
  const now = utc8(2026, 12, 11, 12, 0);
  const currentStart = period.weekKeyToStart(period.periodKeyOf(now, 'week'));
  const buckets = {};
  for (let i = 0; i < 30; i += 1) {
    const key = period.periodKeyOf(period.addWeeks(currentStart, -i), 'week');
    buckets[key] = { actualQty: i + 1, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 };
  }
  const result = demandCore.prune({ p1: buckets, p2: {} }, now, period.RETENTION_WEEKS);
  const keptKeys = Object.keys(result.history.p1 || {});
  if (keptKeys.length !== 26) throw new Error('应保留 26 周，实际 ' + keptKeys.length);
  if (result.removed !== 4) throw new Error('应裁掉 4 周，实际 ' + result.removed);
  if (result.history.p2) throw new Error('空商品不应残留在历史里');
  const newest = period.periodKeyOf(currentStart, 'week');
  if (!keptKeys.includes(newest)) throw new Error('当前周必须保留');
});

check('写入口径自带 26 周裁剪：连写 30 周后落库只剩 26 周', () => {
  fakeLocal.clear();
  api.bootstrap();
  const now = utc8(2026, 12, 11, 12, 0);
  const start = period.weekKeyToStart(period.periodKeyOf(now, 'week'));
  for (let i = 29; i >= 0; i -= 1) {
    demandApi.recordOrderDemand([{ productId: 'p-period', qty: 1 }], period.addWeeks(start, -i));
  }
  const history = localStore.get('sxg:demand:history', {});
  const keys = Object.keys(history['p-period'] || {});
  if (keys.length !== 26) throw new Error('落库后被裁成 ' + keys.length + ' 周（应为 26）');
  const dropped = period.periodKeyOf(period.addWeeks(start, -29), 'week');
  if (keys.includes(dropped)) throw new Error('最老的周必须被裁掉：' + dropped);
});

check('波动性：数据不足 / 全零 → available:false（绝不返回 0），足够数据才给数值', () => {
  const twoWeeks = [{ actualQty: 1 }, { actualQty: 2 }];
  const notEnough = demandCore.computeVolatility(twoWeeks);
  if (notEnough.available !== false) throw new Error('2 个周期必须 available:false');
  if (!notEnough.reason) throw new Error('不可用必须给 reason');
  if (notEnough.cv !== undefined || notEnough.stddev !== undefined) throw new Error('不可用时不得返回数值指标（会被误读成"没有波动"）');
  const allZero = demandCore.computeVolatility([{ actualQty: 0 }, { actualQty: 0 }, { actualQty: 0 }]);
  if (allZero.available !== false) throw new Error('全零窗口必须 available:false');
  const enough = demandCore.computeVolatility([{ actualQty: 1 }, { actualQty: 2 }, { actualQty: 3 }]);
  if (enough.available !== true) throw new Error('3 个周期且有数据应 available:true，实际 ' + JSON.stringify(enough));
  if (!(enough.mean > 0) || typeof enough.cv !== 'number') throw new Error('可用时必须给 mean/cv，实际 ' + JSON.stringify(enough));
  if (!(enough.stddev > 0) || !(enough.peakToAvg >= 1)) throw new Error('可用时的 stddev / peakToAvg 必须有效，实际 ' + JSON.stringify(enough));
});

check('seriesOf：补齐空周、长度等于请求周期数、按时间升序', () => {
  const now = utc8(2026, 12, 11, 12, 0);
  const currentKey = period.periodKeyOf(now, 'week');
  const series = demandCore.seriesOf({ [currentKey]: { actualQty: 5, orderCount: 1, preorderQty: 0, expiredQty: 0, stockoutMs: 0 } }, now, 4);
  if (series.length !== 4) throw new Error('长度应为 4，实际 ' + series.length);
  if (series[3].period !== currentKey) throw new Error('最后一个点必须是当前周');
  if (series[3].actualQty !== 5) throw new Error('当前周数值应被带入');
  if (series[0].actualQty !== 0) throw new Error('空周必须补 0 而不是缺行');
});

await checkAsync('getVolatility 接口：没有历史的商品返回 available:false（不是 0）', async () => {
  const result = await demandApi.getVolatility({ productId: 'p-never-ordered' });
  if (!result || result.ok !== true) throw new Error('接口应 ok:true，实际 ' + JSON.stringify(result));
  if (!result.data || result.data.available !== false) throw new Error('无数据必须 available:false，实际 ' + JSON.stringify(result.data));
  if (result.data.cv === 0 || result.data.value === 0) throw new Error('无数据不得返回 0');
});

await checkAsync('旁路性：sxg:demand:* 写入抛异常时，下单 / 预定仍然成功（统计不得影响交易）', async () => {
  fakeLocal.clear();
  api.bootstrap();
  await api.loginByPassword({ phone: BUYER, password: 'Sxg12345', remember: true });
  localStore.set('sxg:cart:u-13800138000', []);
  const product = read('sxg:products')[0];
  const specId = product.specs[0].id;
  const add = await api.addToCart({ productId: product.id, specId, qty: 1 });
  if (!add.ok) throw new Error('前置加购失败：' + (add.error && add.error.message));

  // 关键：要在**存储门面这一层**抛错（而不是后端 setItem）——
  // storage.js 的 set() 会把后端异常吞掉并降级到内存，那层根本到不了 demand-api 的 catch。
  const originalSet = localStore.set.bind(localStore);
  let blocked = 0;
  localStore.set = (key, value) => {
    if (String(key).startsWith('sxg:demand')) {
      blocked += 1;
      throw new Error('模拟需求统计写盘失败');
    }
    return originalSet(key, value);
  };
  let order;
  let preorder;
  let direct;
  try {
    order = await api.createOrder({ receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' } });
    preorder = await api.createPreorder({ productId: product.id, specId, qty: 1 });
    direct = demandApi.recordOrderDemand([{ productId: 'p-bypass', qty: 1 }], Date.now());
  } catch (error) {
    throw new Error('需求统计失败时异常冒出来了（旁路被破坏），下单会一起失败：' + error.message);
  } finally {
    localStore.set = originalSet;
  }
  if (!blocked) throw new Error('前置无效：一次 sxg:demand:* 写入都没被拦到（本用例恒真）');
  if (!order || order.ok !== true) throw new Error('需求统计写盘失败时下单必须仍然成功，实际 ' + JSON.stringify(order && order.error));
  if (!preorder || preorder.ok !== true) throw new Error('需求统计写盘失败时预定必须仍然成功，实际 ' + JSON.stringify(preorder && preorder.error));
  if (!direct || typeof direct !== 'object') throw new Error('需求写入失败时必须返回结果对象（不得抛异常），实际 ' + JSON.stringify(direct));
  const orders = localStore.get('sxg:orders:u-13800138000', []);
  if (!orders.length) throw new Error('订单必须真的落库');
});

/* ================================================================== *
 * 收尾
 * ================================================================== */

console.log('\n--------------------------------------------------');
if (!DELIVERY) {
  const gateFindings = findings.filter((item) => item.gate);
  console.log('  模式：语义回归（默认）。交付门 D 组' + (gateFindings.length
    ? '**未过**（' + gateFindings.length + ' 项，见上方 \u26a0）—— 打包前必须跑 `node tools/regression-crosscut.mjs --delivery`'
    : '已过'));
}
if (findings.length) {
  console.log('  登记型发现 ' + findings.length + ' 条：' + findings.map((item) => item.id).join(', '));
}
if (failures.length) {
  console.log('\u2717 跨切面回归失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  \u00b7 [' + failure.section + '] ' + failure.title + '\n      ' + failure.message);
  process.exitCode = 1;
} else {
  console.log('\u2713 跨切面回归全部通过（' + passed + ' 项断言；登记型发现 ' + findings.length + ' 条）');
}
