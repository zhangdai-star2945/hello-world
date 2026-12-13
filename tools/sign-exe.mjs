#!/usr/bin/env node
/**
 * 定期购 · EXE 数字签名（可选步骤）
 * ------------------------------------------------------------------
 * 用法：
 *   node tools/sign-exe.mjs --self-signed          # 生成/复用自签名证书并签名
 *   node tools/sign-exe.mjs --pfx <文件> [--password <密码>]   # 用真实证书签名
 *   node tools/sign-exe.mjs --verify                # 只检查当前签名状态
 *
 * ⚠️ 必须先读这段，别对自签名抱错期待：
 *   自签名证书**不会**消除 SmartScreen 的「已保护你的电脑」提示 —— Windows 只信任
 *   商业 CA 或（管理员导入过根证书的）企业 CA 签发、且积累过信誉的签名。
 *   自签名能带来的是：① 文件带有可验证的数字签名（导入该证书的机器上可确认未被篡改）；
 *   ② 企业/内网环境把证书导入「受信任的根证书颁发机构」后，程序以受信任发布者身份运行。
 *   如果你要的是「双击不再弹警告」，唯一可靠途径是购买代码签名证书（OV/EV）。
 *
 * 签名工具优先级：Windows SDK 的 signtool.exe → PowerShell Set-AuthenticodeSignature。
 * 全部通过 → exit 0；失败 → 打印原因并 exit 1（不会静默跳过）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const EXE = path.resolve(ROOT, argOf('exe', path.join('..', '交付', '定期购.exe')));
const PFX = argOf('pfx', '');
const PASSWORD = argOf('password', '');
const SELF_SIGNED = argv.includes('--self-signed');
const VERIFY_ONLY = argv.includes('--verify');
const CERT_DIR = path.join(ROOT, '.build', 'signing');
const SELF_PFX = path.join(CERT_DIR, 'dingqigou-selfsigned.pfx');
const CERT_SUBJECT = 'CN=定期购项目组 (演示自签名), O=定期购, C=CN';

const log = (msg) => console.log(msg);

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 120000 });
}

/** 读取当前签名状态（Get-AuthenticodeSignature） */
function readSignature() {
  try {
    const out = powershell(
      '$s = Get-AuthenticodeSignature -LiteralPath \'' + EXE + '\'; ' +
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
      'Write-Output ("Status=" + $s.Status); ' +
      'Write-Output ("Signer=" + ($(if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { "(无)" }))); ' +
      'Write-Output ("NotAfter=" + ($(if ($s.SignerCertificate) { $s.SignerCertificate.NotAfter.ToString("yyyy-MM-dd") } else { "-" })))',
    );
    const fields = {};
    for (const line of out.split(/\r?\n/)) {
      const index = line.indexOf('=');
      if (index > 0) fields[line.slice(0, index).trim()] = line.slice(index + 1).trim();
    }
    return fields;
  } catch (error) {
    return { Status: '查询失败', Signer: String(error && error.message).slice(0, 120) };
  }
}

/** 优先使用 Windows SDK 的 signtool；找不到则回退到 PowerShell */
function findSigntool() {
  const candidates = [];
  const roots = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files\\Windows Kits\\10\\bin',
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const kits = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `Get-ChildItem -LiteralPath '${root}' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -ExpandProperty FullName`],
        { encoding: 'utf8' }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      for (const kit of kits) {
        for (const arch of ['x64', 'x86', 'arm64']) {
          const p = path.join(kit, arch, 'signtool.exe');
          if (existsSync(p)) candidates.push(p);
        }
      }
    } catch (error) {
      /* 忽略：没有 SDK 就走 PowerShell 回退 */
    }
  }
  return candidates[0] || null;
}

/** 生成（或复用）自签名代码签名证书，用当前用户证书库管理，导出 PFX 供签名使用 */
function ensureSelfSignedCert() {
  mkdirSync(CERT_DIR, { recursive: true });
  if (existsSync(SELF_PFX)) {
    log('  · 复用已有自签名证书：' + path.relative(ROOT, SELF_PFX));
    return;
  }
  log('  · 生成自签名代码签名证书（仅本机使用，私钥不会外传）...');
  const script = [
    `$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject '${CERT_SUBJECT}' ` +
    `-CertStoreLocation 'Cert:\\CurrentUser\\My' -NotAfter (Get-Date).AddYears(3) ` +
    `-KeyUsage DigitalSignature -KeyExportPolicy Exportable`,
    `$pwd = ConvertTo-SecureString -String 'dingqigou-demo' -Force -AsPlainText`,
    `Export-PfxCertificate -Cert $cert -FilePath '${SELF_PFX}' -Password $pwd | Out-Null`,
    `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8`,
    `Write-Output ("Thumbprint=" + $cert.Thumbprint)`,
  ].join('; ');
  const out = powershell(script);
  const thumb = (out.match(/Thumbprint=([0-9A-F]+)/i) || [])[1] || '(未知)';
  log('  · 证书指纹：' + thumb);
}

/** 执行签名：signtool 优先，回退 PowerShell Set-AuthenticodeSignature */
function sign() {
  const pfx = PFX || SELF_PFX;
  const password = PFX ? PASSWORD : 'dingqigou-demo';
  if (!existsSync(pfx)) throw new Error('证书文件不存在：' + pfx);

  const signtool = findSigntool();
  if (signtool) {
    log('  · 使用 signtool：' + signtool);
    execFileSync(signtool, [
      'sign', '/fd', 'SHA256', '/f', pfx, '/p', password, '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256', EXE,
    ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000 });
    return 'signtool';
  }

  log('  · 未找到 signtool（未安装 Windows SDK）→ 回退 PowerShell Set-AuthenticodeSignature');
  // 注意：Get-PfxCertificate 没有 -Password 参数，必须用 X509Certificate2 构造函数读带密码的 PFX
  const script = [
    `$pwd = ConvertTo-SecureString -String '${password}' -Force -AsPlainText`,
    `$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2('${pfx}', $pwd)`,
    `$r = Set-AuthenticodeSignature -LiteralPath '${EXE}' -Certificate $cert -TimestampServer 'http://timestamp.digicert.com'`,
    `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8`,
    `Write-Output ("Status=" + $r.Status)`,
  ].join('; ');
  const out = powershell(script);
  log('  · ' + out.trim());
  return 'powershell';
}

/* ------------------------------ 主流程 ------------------------------ */

log('定期购 · EXE 数字签名');
log('目标：' + path.relative(ROOT, EXE) + (existsSync(EXE) ? '' : '（不存在）'));
if (!existsSync(EXE)) {
  console.error('✗ 未找到目标 exe，请先运行 node tools/build-exe.mjs');
  process.exit(2);
}

const before = readSignature();
log('  签名前：' + before.Status + (before.Signer ? ' / ' + before.Signer : ''));

if (VERIFY_ONLY) {
  log('');
  log(before.Status === 'Valid' ? '✓ 签名有效' : '· 当前状态：' + before.Status + '（未签名属正常，本步骤是可选的）');
  process.exit(0);
}
if (!SELF_SIGNED && !PFX) {
  console.error('✗ 请指定 --self-signed 或 --pfx <证书文件>（或加 --verify 只查看状态）');
  process.exit(2);
}

try {
  if (SELF_SIGNED && !PFX) ensureSelfSignedCert();
  const tool = sign();
  const after = readSignature();
  log('');
  log('  签名后：' + after.Status + (after.Signer ? ' / ' + after.Signer : ''));
  if (after.NotAfter && after.NotAfter !== '-') log('  证书有效期至：' + after.NotAfter);
  log('');
  if (after.Status === 'Valid') {
    log('✓ 已签名（工具：' + tool + '）');
    log('');
    log('  提醒：自签名**不会**消除 SmartScreen 提示。要消除它需要商业代码签名证书（OV/EV）。');
    log('  若在企业内网分发，可把证书导入「受信任的根证书颁发机构」与「受信任的发布者」后生效。');
    process.exit(0);
  }
  console.error('✗ 签名后状态不是 Valid：' + after.Status);
  process.exit(1);
} catch (error) {
  console.error('✗ 签名失败：' + String((error && (error.stderr || error.message)) || error).slice(0, 400));
  process.exit(1);
}
