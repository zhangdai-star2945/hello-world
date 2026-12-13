#!/usr/bin/env node
/**
 * 定期购 · 单文件 EXE 构建脚本（Node SEA）
 * ------------------------------------------------------------------
 * 用法：node tools/build-exe.mjs [--skip-verify]
 *
 * 流程：
 *   1. 收集 index.html 与 src/** 作为 SEA assets
 *   2. 生成 .build/sea-config.json，调用 node --experimental-sea-config 产出 blob
 *   3. 复制当前 node.exe 作为宿主
 *   4. 用 postject 把 blob 注入宿主，产出 dist/定期购.exe（单文件、免安装、免 src 目录）
 *   5. 调用 tools/verify-exe.mjs 做等价性验证
 *
 * 说明：postject 是**构建期工具**，安装在 .build/tools 下，不进入项目依赖，也不影响运行时零依赖。
 */
import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync, rmSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = path.join(ROOT, '.build');
const TOOLS_DIR = path.join(BUILD_DIR, 'tools');
/**
 * 产物落点：默认交付夹。传 `--out dist` 可只产出到源码树的 dist/。
 * 为什么需要：交付夹里的旧 exe 若正在运行，Windows 会锁住**它所在的目录**，
 * 此时无法把新产物写进交付夹；先产出到 dist/ 验证，等程序关闭再并入。
 */
const argValue = (name, fallback) => {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const OUT_ARG = argValue('out', '');
const DIST_DIR = OUT_ARG ? path.resolve(ROOT, OUT_ARG) : path.resolve(ROOT, '..', '交付');
const EXE_NAME = '定期购.exe';
const EXE_PATH = path.join(DIST_DIR, EXE_NAME);
const BLOB_PATH = path.join(BUILD_DIR, 'sea-prep.blob');
const CONFIG_PATH = path.join(BUILD_DIR, 'sea-config.json');
const ENTRY = 'tools/exe-entry.cjs';
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

function log(msg) {
  console.log(msg);
}

/* ------------------------- 1. 收集内嵌资源 ------------------------- */

function collectAssets() {
  const assets = {};
  const indexPath = path.join(ROOT, 'index.html');
  if (!existsSync(indexPath)) throw new Error('未找到 index.html，无法打包');
  assets['index.html'] = 'index.html';

  const srcDir = path.join(ROOT, 'src');
  if (!existsSync(srcDir)) throw new Error('未找到 src/ 目录，无法打包');
  for (const entry of readdirSync(srcDir, { recursive: true })) {
    const abs = path.join(srcDir, entry);
    if (!statSync(abs).isFile()) continue;
    const key = 'src/' + entry.split(path.sep).join('/');
    assets[key] = rel(abs);
  }
  return assets;
}

/* --------------------------- 2. 生成 blob --------------------------- */

function buildBlob(assets) {
  mkdirSync(BUILD_DIR, { recursive: true });
  const config = {
    main: ENTRY,
    output: rel(BLOB_PATH),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets,
  };
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
  execFileSync(process.execPath, ['--experimental-sea-config', rel(CONFIG_PATH)], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (!existsSync(BLOB_PATH)) throw new Error('SEA blob 生成失败');
  return statSync(BLOB_PATH).size;
}

/* --------------------------- 3. 注入宿主 --------------------------- */

function ensurePostject() {
  const cli = path.join(TOOLS_DIR, 'node_modules', 'postject', 'dist', 'cli.js');
  if (existsSync(cli)) return cli;
  log('  · 首次构建：安装构建期工具 postject ...');
  mkdirSync(TOOLS_DIR, { recursive: true });
  if (!existsSync(path.join(TOOLS_DIR, 'package.json'))) {
    writeFileSync(path.join(TOOLS_DIR, 'package.json'), JSON.stringify({ name: 'sea-build-tools', private: true }, null, 2), 'utf8');
  }
  execSync('npm.cmd install postject --silent --no-audit --no-fund', { cwd: TOOLS_DIR, stdio: 'inherit' });
  if (!existsSync(cli)) throw new Error('postject 安装失败');
  return cli;
}

/** 构建期工具 rcedit：写入图标与 VERSIONINFO（仅在 postject 之前可用） */
function ensureRcedit() {
  const candidates = [
    path.join(TOOLS_DIR, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'),
    path.join(TOOLS_DIR, 'node_modules', 'rcedit', 'bin', 'rcedit.exe'),
  ];
  const found = candidates.find((item) => existsSync(item));
  if (found) return found;
  log('  · 首次构建：安装构建期工具 rcedit ...');
  mkdirSync(TOOLS_DIR, { recursive: true });
  if (!existsSync(path.join(TOOLS_DIR, 'package.json'))) {
    writeFileSync(path.join(TOOLS_DIR, 'package.json'), JSON.stringify({ name: 'sea-build-tools', private: true }, null, 2), 'utf8');
  }
  execSync('npm.cmd install rcedit --silent --no-audit --no-fund', { cwd: TOOLS_DIR, stdio: 'inherit' });
  const installed = candidates.find((item) => existsSync(item));
  if (!installed) throw new Error('rcedit 安装失败');
  return installed;
}

/** 构建期工具 upx：可选，用于后续压缩瘦身 */
function findUpx() {
  const candidates = [
    path.join(BUILD_DIR, 'upx', 'upx-5.2.1-win64', 'upx.exe'),
    path.join(BUILD_DIR, 'upx', 'upx.exe'),
  ];
  return candidates.find((item) => existsSync(item)) || null;
}

/**
 * 写图标与版本资源
 * 必须在 postject 注入 **之前**：rcedit 会整体重写 PE 资源节，
 * 若在 SEA 注入后执行，postject 追加的 blob 与 fuse 会被破坏。
 *
 * 另有一个坑：rcedit 对**含非 ASCII 字符的路径参数**处理不可靠，会以
 * `Fatal error: Unable to commit changes` 失败（本项目目录名是中文）。
 * 因此这里把宿主先复制到 `.build/work/app.exe`（纯 ASCII），在那里写资源，
 * 再移动/复制到目标路径。
 */
function applyIconAndVersion() {
  const iconPath = path.join(ROOT, 'tools', 'assets', 'app-icon.ico');
  const versionJson = path.join(ROOT, 'src', 'assets', 'version.json');
  if (!existsSync(iconPath)) throw new Error('缺少图标 tools/assets/app-icon.ico，请先运行 node tools/make-icon.mjs');
  if (!existsSync(versionJson)) throw new Error('缺少版本事实 src/assets/version.json，请先运行 node tools/make-version.mjs');

  const info = JSON.parse(readFileSync(versionJson, 'utf8'));
  const rcedit = ensureRcedit();

  const work = path.join(BUILD_DIR, 'work');
  mkdirSync(work, { recursive: true });
  const asciiExe = path.join(work, 'app.exe');
  const asciiIcon = path.join(work, 'app.ico');
  rmSync(asciiExe, { force: true });
  copyFileSync(EXE_PATH, asciiExe);
  copyFileSync(iconPath, asciiIcon);

  const args = [
    asciiExe,
    '--set-icon', asciiIcon,
    '--set-version-string', 'ProductName', info.productName,
    '--set-version-string', 'FileDescription', info.fileDescription,
    '--set-version-string', 'CompanyName', info.companyName,
    '--set-version-string', 'LegalCopyright', info.legalCopyright,
    '--set-version-string', 'OriginalFilename', info.originalFilename,
    '--set-version-string', 'InternalName', info.internalName,
    '--set-version-string', 'Comments', info.comment,
    '--set-file-version', info.versionText,
    '--set-product-version', info.versionText,
  ];
  try {
    execFileSync(rcedit, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    const detail = String((error && (error.stderr || error.message)) || '').trim().split('\n').slice(-4).join(' / ');
    throw new Error('rcedit 写入图标 / 版本资源失败：' + detail);
  }
  copyFileSync(asciiExe, EXE_PATH);
  const grew = statSync(EXE_PATH).size - statSync(asciiExe).size;
  log('  · 图标 + 版本资源：' + info.productName + ' ' + info.versionText + ' · ' + info.companyName
    + '（FileVersion=' + info.versionText + '，描述为中文；资源 ' + (grew > 0 ? '+' : '') + grew + ' 字节）');
}

function buildExe(blobSize) {
  mkdirSync(DIST_DIR, { recursive: true });
  if (existsSync(EXE_PATH)) {
    try {
      rmSync(EXE_PATH, { force: true });
    } catch (error) {
      // Windows 不允许删除/覆盖正在运行的可执行文件，但允许**重命名**它
      // （MoveFileEx 语义：运行中的映像被占用的是文件内容，不是目录项）。
      // 这样即使交付夹里的 exe 正开着，也能把新版写到原路径，不打扰正在使用的用户。
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const retired = EXE_PATH + '.old-' + stamp;
      try {
        renameSync(EXE_PATH, retired);
        log('  · 检测到旧 exe 正在运行：已改名保留为 ' + path.basename(retired) + '，新版写入原路径');
      } catch (renameError) {
        throw new Error(
          '无法替换 ' + EXE_NAME + '：文件被占用且重命名失败。\n' +
          '  处理：关闭正在运行的程序窗口（或结束对应进程）后重试。\n' +
          '  原因：' + (renameError && renameError.message ? renameError.message : String(renameError)),
        );
      }
    }
  }
  const hostPath = hostArg && existsSync(hostArg) ? hostArg : process.execPath;
  const hostSize = statSync(hostPath).size;
  log('  · 复制 Node 宿主：' + (hostSize / 1024 / 1024).toFixed(1) + ' MB  (' + hostPath + ')');
  copyFileSync(hostPath, EXE_PATH);

  applyIconAndVersion();
  const sized = statSync(EXE_PATH).size;

  const cli = ensurePostject();
  log('  · 注入 SEA blob：' + (blobSize / 1024).toFixed(1) + ' KB');
  execFileSync(process.execPath, [rel(cli), rel(EXE_PATH), 'NODE_SEA_BLOB', rel(BLOB_PATH), '--sentinel-fuse', SENTINEL_FUSE], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return { exeSize: statSync(EXE_PATH).size, hostSize, sized };
}

/**
 * 可选：UPX 压缩（默认 NRV -9；`--compress=lzma` 换更小但更慢的 LZMA；`--no-compress` 关闭）
 * 三档实测（同一台机器，见 README 与 docs）：
 *   none : 89.3 MB / 首次就绪 ≈0.17 s
 *   nrv  : 27.2 MB / ≈0.42–0.48 s   ← 默认，体积与启动的平衡点
 *   lzma : 22.7 MB / ≈1.4–2.8 s     ← 只推荐给「归档分发、不在乎启动」的场景
 * 注意：体积最小的 lzma 在启动上要慢 3–6 倍，所以**不能**默默选它。
 */
function compressExe() {
  if (!wantCompress) {
    log('  · 已跳过 UPX 压缩（--no-compress）');
    return 0;
  }
  const upx = findUpx();
  if (!upx) {
    log('  · 未找到 UPX（.build/upx/upx-5.2.1-win64/upx.exe），跳过压缩。');
    log('    如需压缩：从 https://github.com/upx/upx/releases 下载 upx-5.2.1-win64.zip');
    log('    解压到 .build/upx/upx-5.2.1-win64/ 后重跑本脚本（或用 --no-compress 明确关闭）。');
    return 0;
  }
  const before = statSync(EXE_PATH).size;
  const args = compressMode === 'lzma' ? ['--lzma', '--force', rel(EXE_PATH)] : ['-9', '--force', rel(EXE_PATH)];
  log('  · UPX 压缩中（' + (compressMode === 'lzma' ? '--lzma，体积最小但启动较慢' : '-9，默认平衡档') + '）...');
  execFileSync(upx, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  const after = statSync(EXE_PATH).size;
  log('  · 压缩：' + (before / 1024 / 1024).toFixed(1) + ' MB → ' + (after / 1024 / 1024).toFixed(1)
    + ' MB（保留 ' + ((after / before) * 100).toFixed(1) + '%）');
  return after;
}

/* ------------------------------ 主流程 ------------------------------ */

const argOf = (name, fallback) => {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
/** 压缩默认开启（NRV -9）；--no-compress 关闭；--compress=lzma 换体积更小但启动更慢的 LZMA */
const wantCompress = !process.argv.includes('--no-compress');
const compressMode = argOf('compress', 'nrv') === 'lzma' ? 'lzma' : 'nrv';
const hostArg = argOf('host', '');

log('定期购 · 单文件 EXE 构建');
log('  压缩：' + (wantCompress ? compressMode + '（' + (compressMode === 'lzma' ? '体积最小 / 启动较慢' : '默认平衡档') + '）' : '关闭')
  + '   宿主：' + (hostArg || '当前 node（' + process.execPath + '）'));
log('');
log('[0/5] 生成图标与版本资源 ...');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'make-icon.mjs')], { cwd: ROOT, stdio: 'inherit' });
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'make-version.mjs')], { cwd: ROOT, stdio: 'inherit' });

log('');
/**
 * 顺序很重要：make-version 会重写 src/assets/version.json（generatedAt），
 * 必须**先于** make-dist 执行；否则复制进交付夹的永远是上一版 version.json，
 * 交付门 D 组「交付夹 src/** 与源 src/** 哈希一致」会红（2026-12-13 实证：差 34 秒）。
 */
log('[1/5] 组装交付文件夹「定期购」...');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'make-dist.mjs')], { cwd: ROOT, stdio: 'inherit' });

log('[2/5] 收集内嵌资源 ...');
const assets = collectAssets();
const totalAssetBytes = Object.values(assets).reduce((sum, p) => sum + statSync(path.join(ROOT, p)).size, 0);
log('  · ' + Object.keys(assets).length + ' 个文件 / ' + (totalAssetBytes / 1024).toFixed(1) + ' KB');

log('[3/5] 生成 SEA blob ...');
const blobSize = buildBlob(assets);
log('  · blob ' + (blobSize / 1024).toFixed(1) + ' KB');

log('[4/5] 组装 exe（宿主 → 图标/版本 → SEA 注入）...');
const built = buildExe(blobSize);
log('  · ' + EXE_NAME + ' = ' + (built.exeSize / 1024 / 1024).toFixed(1) + ' MB（宿主 '
  + (built.hostSize / 1024 / 1024).toFixed(1) + ' MB + 资源 ' + ((built.sized - built.hostSize) / 1024).toFixed(1) + ' KB + blob）');

log('[5/5] 体积优化 ...');
compressExe();

log('[验证] 检查产物等价性与资源 ...');
if (process.argv.includes('--skip-verify')) {
  log('  · 已跳过（--skip-verify）');
} else {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'verify-exe.mjs')], { cwd: ROOT, stdio: 'inherit' });
}

log('');
log('完成：' + EXE_PATH + '  (' + (statSync(EXE_PATH).size / 1024 / 1024).toFixed(1) + ' MB)');
