#!/usr/bin/env node
/**
 * 定期购 · EXE 等价性验证
 * ------------------------------------------------------------------
 * 把 dist/定期购.exe 真实启动起来，逐项验证它的行为与 server.mjs 一致：
 *   1. 内嵌资源完整性：每个 src/** 与 index.html 的响应字节数与原文件完全一致
 *   2. MIME：.js/.mjs → text/javascript，.css → text/css，/ → text/html
 *   3. 深链接回退：未知的无扩展名路径返回 index.html（200）
 *   4. 缺失静态资源：.js 不存在 → 404（而不是回退 HTML）
 *   5. 路径穿越与敏感路径：/../ 与 /.git/ 等 → 403
 *   6. 缓存头：Cache-Control: no-store
 *   7. HEAD 支持
 *
 * 用法：node tools/verify-exe.mjs [--port 5273]
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
/** 默认验证交付夹里的 exe；可用 --exe <path> 指向别的产物（例如 dist/ 下的构建结果） */
const EXE = path.resolve(ROOT, argOf('exe', path.join('..', '交付', '定期购.exe')));
const PORT = Number(argOf('port', 5273));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(pathname, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function collectDiskAssets() {
  const out = [];
  out.push({ key: 'index.html', abs: path.join(ROOT, 'index.html') });
  const srcDir = path.join(ROOT, 'src');
  for (const entry of readdirSync(srcDir, { recursive: true })) {
    const abs = path.join(srcDir, entry);
    if (!statSync(abs).isFile()) continue;
    out.push({ key: 'src/' + entry.split(path.sep).join('/'), abs });
  }
  return out;
}

let failures = 0;
const check = (ok, label, detail) => {
  if (!ok) failures++;
  console.log((ok ? '  ✓ ' : '  ✗ ') + label + (detail ? '   [' + detail + ']' : ''));
};

/** 极简 PNG 解码（仅支持我们生成的 RGBA/8bit 无隔行 PNG，用于图标像素断言） */
function decodePng(file) {
  try {
    const buf = readFileSync(file);
    let pos = 8;
    const idat = [];
    let width = 0;
    let height = 0;
    while (pos < buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      const data = buf.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        if (data[8] !== 8 || data[9] !== 6) return null; // 只处理 8bit RGBA
      } else if (type === 'IDAT') {
        idat.push(data);
      }
      pos += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat));
    const stride = width * 4;
    const px = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (stride + 1)];
      if (filter !== 0) return null; // 只处理 filter=none
      raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)).copy(px, y * stride);
    }
    return { width, height, px };
  } catch (error) {
    return null;
  }
}

async function main() {
  if (!existsSync(EXE)) {
    console.error('✗ 未找到 ' + path.relative(ROOT, EXE) + '，请先运行 node tools/build-exe.mjs');
    process.exit(2);
  }
  const exeBytes = statSync(EXE).size;
  console.log('验证目标：' + path.relative(ROOT, EXE) + '  (' + (exeBytes / 1024 / 1024).toFixed(1) + ' MB)');
  console.log('');

  // 启动耗时（压缩后的产物需要运行时解压，这个数字要如实记录）
  const startedAt = Date.now();
  const child = spawn(EXE, ['--port', String(PORT), '--no-open'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let banner = '';
  child.stdout.on('data', (d) => { banner += d.toString('utf8'); });
  child.stderr.on('data', (d) => { banner += d.toString('utf8'); });

  // 等待端口就绪
  let ready = false;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try { await request('/'); ready = true; break; } catch {}
  }
  if (!ready) {
    console.error('✗ exe 启动失败或端口未监听。输出：\n' + banner);
    try { child.kill(); } catch {}
    process.exit(1);
  }
  const startupMs = Date.now() - startedAt;
  console.log('exe 已启动（就绪耗时 ' + startupMs + ' ms），输出：');
  banner.trim().split(/\r?\n/).slice(0, 8).forEach((l) => console.log('  | ' + l));
  console.log('');

  // 前置：图标与版本资源（这两项不是"服务行为"，单独成节）
  console.log('[0] PE 资源：图标与版本信息');
  const versionJsonPath = path.join(ROOT, 'src', 'assets', 'version.json');
  const iconPath = path.join(ROOT, 'tools', 'assets', 'app-icon.ico');
  if (existsSync(versionJsonPath)) {
    const info = JSON.parse(readFileSync(versionJsonPath, 'utf8'));
    try {
      const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $v=(Get-Item -LiteralPath '${EXE}').VersionInfo; ` +
        `$v.ProductName + "\`n" + $v.FileDescription + "\`n" + $v.CompanyName + "\`n" + $v.LegalCopyright + "\`n" + $v.FileVersion + "\`n" + $v.ProductVersion`],
        { encoding: 'utf8', timeout: 30000 });
      const [productName, fileDescription, companyName, legalCopyright, fileVersion, productVersion] = raw.split(/\r?\n/).map((s) => s.trim());
      check(productName === info.productName, '产品名与 version.json 一致', productName);
      check(fileVersion === info.versionText && productVersion === info.versionText, '文件版本 / 产品版本一致', fileVersion + ' / ' + productVersion);
      check(fileDescription === info.fileDescription, '文件描述一致（中文）', fileDescription);
      check(companyName === info.companyName, '公司名一致', companyName);
      check(legalCopyright === info.legalCopyright, '版权信息一致', legalCopyright);
    } catch (error) {
      check(false, '读取 VERSIONINFO', String(error && error.message).slice(0, 120));
    }
  } else {
    check(false, '缺少 src/assets/version.json（先跑 node tools/make-version.mjs）', 'missing');
  }

  if (existsSync(iconPath)) {
    // 用 PowerShell 的 ExtractAssociatedIcon 从 exe 里取回图标，与磁盘 .ico 的 256 尺寸比像素
    try {
      const outIcon = path.join(ROOT, '.build', 'work', 'extracted-icon.png');
      mkdirSync(path.dirname(outIcon), { recursive: true });
      execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `Add-Type -AssemblyName System.Drawing; ` +
        `$i=[System.Drawing.Icon]::ExtractAssociatedIcon('${EXE}'); ` +
        `$b=$i.ToBitmap(); $b.Save('${outIcon}', [System.Drawing.Imaging.ImageFormat]::Png); ` +
        `"$($b.Width)x$($b.Height)"`],
        { encoding: 'utf8', timeout: 30000 });
      const size = statSync(outIcon).size;
      check(existsSync(outIcon) && size > 500, 'exe 内嵌图标可被系统提取（ExtractAssociatedIcon）', size + ' 字节 PNG');
      // 更强判据：提取出来的图标必须是**我们画的那个**（品牌橙主调），而不是 Node.js 默认图标。
      // 只验证"命令没报错"是不够的——图标没写进去时命令同样会成功。
      const png = decodePng(outIcon);
      if (png) {
        let brand = 0;
        let total = 0;
        for (let i = 0; i < png.px.length; i += 4) {
          if (png.px[i + 3] < 128) continue;
          total += 1;
          const r = png.px[i];
          const g = png.px[i + 1];
          const b = png.px[i + 2];
          if (r > 200 && g > 60 && g < 160 && b > 30 && b < 130) brand += 1;
        }
        const ratio = total ? brand / total : 0;
        check(ratio > 0.35, '图标确为品牌橙日历（非 Node 默认图标）', '品牌色占比 ' + (ratio * 100).toFixed(1) + '%，尺寸 ' + png.width + '×' + png.height);
      } else {
        check(false, '解析提取出的图标 PNG', '解析失败');
      }
    } catch (error) {
      check(false, '提取 exe 内嵌图标', String(error && error.message).slice(0, 120));
    }
    // 再从二进制层面确认图标数据（我们的 ICO 内嵌 256 PNG，其特征串应出现在资源中）
    const exeBuf = readFileSync(EXE);
    const icoBuf = readFileSync(iconPath);
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const firstPng = icoBuf.subarray(icoBuf.indexOf(pngMagic), icoBuf.indexOf(pngMagic) + 64);
    check(exeBuf.includes(firstPng), 'exe 二进制内含图标 PNG 负载', '匹配 ' + firstPng.length + ' 字节头');
  } else {
    check(false, '缺少 tools/assets/app-icon.ico（先跑 node tools/make-icon.mjs）', 'missing');
  }
  console.log('');

  try {
    // 1) 资源完整性
    console.log('[1] 内嵌资源完整性（逐字节比对磁盘源码）');
    const assets = collectDiskAssets();
    let mismatch = 0;
    for (const a of assets) {
      const res = await request('/' + a.key);
      const disk = readFileSync(a.abs);
      const same = res.status === 200 && res.body.length === disk.length && res.body.equals(disk);
      if (!same) {
        mismatch++;
        if (mismatch <= 5) console.log('    ! ' + a.key + ' status=' + res.status + ' exe=' + res.body.length + 'B disk=' + disk.length + 'B');
      }
    }
    check(mismatch === 0, assets.length + ' 个资源全部一致', mismatch ? mismatch + ' 个不一致' : 'ok');

    // 2) MIME
    console.log('[2] MIME 类型');
    const js = await request('/src/js/main.js');
    check(String(js.headers['content-type']).startsWith('text/javascript'), '.js → text/javascript', js.headers['content-type']);
    const css = await request('/src/styles/tokens.css');
    check(String(css.headers['content-type']).startsWith('text/css'), '.css → text/css', css.headers['content-type']);
    const html = await request('/');
    check(String(html.headers['content-type']).startsWith('text/html'), '/ → text/html', html.headers['content-type']);

    // 3) 深链接回退
    console.log('[3] 深链接回退（无扩展名未知路径应回 index.html）');
    const deep = await request('/some/deep/route');
    const indexBuf = readFileSync(path.join(ROOT, 'index.html'));
    check(deep.status === 200 && deep.body.equals(indexBuf), '/some/deep/route 回退 index.html', 'status=' + deep.status);

    // 4) 缺失静态资源 404
    console.log('[4] 缺失静态资源应为 404（不得回退 HTML）');
    const miss = await request('/src/js/__not_exist__.js');
    check(miss.status === 404, '缺失 .js → 404', 'status=' + miss.status + ' body=' + miss.body.toString('utf8').slice(0, 40));

    // 5) 敏感路径与穿越
    // 说明：形如 /%2e%2e/secret 的路径会被 path.normalize 归一化为 /secret（根内），
    // 与 server.mjs 行为一致 —— 它既不越界、也不属于静态资源，于是走 SPA 深链接回退返回 index.html。
    // 因此这里的判定标准是「**绝不返回应用之外的任何内容**」：
    //   403/404（拒绝）或 200 且响应体恰好等于 index.html。
    console.log('[5] 敏感路径与路径穿越防护（判定：不得返回应用之外的内容）');
    for (const p of ['/.git/config', '/../server.mjs', '/../../Windows/win.ini', '/docs/00-master-workflow.md', '/tools/build-exe.mjs', '/%2e%2e/secret', '/.gitattributes']) {
      const r = await request(p);
      const noLeak = r.status === 403 || r.status === 404 || (r.status === 200 && r.body.equals(indexBuf));
      const how = r.status === 200 ? '回退 index.html' : '拒绝';
      check(noLeak, p + ' 未泄露非应用内容（' + how + '）', 'status=' + r.status + ' bytes=' + r.body.length);
    }

    // 6) 缓存头
    console.log('[6] 响应头');
    const home = await request('/');
    check(home.headers['cache-control'] === 'no-store', 'Cache-Control: no-store', home.headers['cache-control']);
    check(home.headers['x-content-type-options'] === 'nosniff', 'X-Content-Type-Options: nosniff', home.headers['x-content-type-options']);

    // 7) HEAD
    console.log('[7] HEAD 支持');
    const head = await request('/src/js/main.js', 'HEAD');
    const full = await request('/src/js/main.js');
    check(head.status === 200 && head.body.length === 0 && Number(head.headers['content-length']) === full.body.length,
      'HEAD 返回头但无 body', 'status=' + head.status + ' body=' + head.body.length + ' len=' + head.headers['content-length']);

    // 8) 方法限制
    console.log('[8] 非 GET/HEAD 方法');
    const post = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: '/', method: 'POST' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end('x');
    });
    check(post === 405, 'POST → 405', 'status=' + post);
  } finally {
    try { child.kill(); } catch {}
    await sleep(400);
  }

  console.log('');
  console.log(failures === 0 ? '✓ EXE 验证全部通过' : '✗ EXE 验证失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('✗ 验证异常：' + (e && e.stack || e)); process.exit(2); });
