#!/usr/bin/env node
/**
 * 定期购 · 版本资源生成器
 * ------------------------------------------------------------------
 * 用法：node tools/make-version.mjs
 * 产物：
 *   src/assets/version.json   程序内可读的版本事实（网页「关于」/构建校验都用它）
 *   .build/version-info.rc    Windows VERSIONINFO 资源脚本（可审计；rcedit 走命令行等价参数）
 *
 * 单一事实来源：src/js/core/constants.js 的 APP_NAME / APP_VERSION / SCHEMA_VERSION。
 * 改版本号只改那里，然后重跑本脚本 + 重新构建 exe。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 从 constants.js 文本里抓一个 `export const NAME = '...'` 的字面量 */
function readConst(source, name) {
  const match = source.match(new RegExp('export const ' + name + "\\s*=\\s*'([^']*)'"));
  if (!match) throw new Error('未能从 constants.js 读到 ' + name);
  return match[1];
}

function readNumberConst(source, name) {
  const match = source.match(new RegExp('export const ' + name + '\\s*=\\s*(\\d+)'));
  if (!match) throw new Error('未能从 constants.js 读到 ' + name);
  return Number(match[1]);
}

const constants = readFileSync(path.join(ROOT, 'src', 'js', 'core', 'constants.js'), 'utf8');
const productName = readConst(constants, 'APP_NAME');            // 定期购
const appVersion = readConst(constants, 'APP_VERSION');          // v1.1.0 · 定期采购分支
const schemaVersion = readNumberConst(constants, 'SCHEMA_VERSION');

// v1.1.0 · 定期采购分支 → 1.1.0 / 1,1,0,0
const semver = appVersion.replace(/^v/, '').split('·')[0].trim();
const parts = semver.split('.').map((n) => parseInt(n, 10) || 0);
while (parts.length < 4) parts.push(0);
const versionText = parts.slice(0, 3).join('.');
const versionTuple = parts.slice(0, 4).join(',');

const info = {
  productName,
  appVersion,
  versionText,
  schemaVersion,
  fileDescription: '定期购 —— 定期采购与条件触发自动采购（双休购分支）',
  companyName: '定期购项目组',
  legalCopyright: '© 2026 定期购项目组 · 演示项目，仅用于学习与演示',
  originalFilename: productName + '.exe',
  internalName: productName,
  comment: '零依赖原生 Web 栈；数据保存在浏览器 localStorage，无后端。',
  generatedAt: new Date().toISOString(),
};

mkdirSync(path.join(ROOT, 'src', 'assets'), { recursive: true });
mkdirSync(path.join(ROOT, '.build'), { recursive: true });
const jsonPath = path.join(ROOT, 'src', 'assets', 'version.json');
writeFileSync(jsonPath, JSON.stringify(info, null, 2) + '\n', 'utf8');

// VERSIONINFO 资源脚本（等价于 rcedit 将要写入的内容，便于人工审计）
const rc = `// 由 tools/make-version.mjs 生成，勿手改；改版本请改 src/js/core/constants.js
#pragma code_page(65001)

VS_VERSION_INFO VERSIONINFO
 FILEVERSION ${versionTuple.replace(/,/g, ',')}
 PRODUCTVERSION ${versionTuple.replace(/,/g, ',')}
 FILEFLAGSMASK 0x3fL
 FILEFLAGS 0x0L
 FILEOS 0x40004L
 FILETYPE 0x1L
 FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "080404b0"
        BEGIN
            VALUE "CompanyName",      "${info.companyName}"
            VALUE "FileDescription",  "${info.fileDescription}"
            VALUE "FileVersion",      "${versionText}"
            VALUE "InternalName",     "${info.internalName}"
            VALUE "LegalCopyright",   "${info.legalCopyright}"
            VALUE "OriginalFilename", "${info.originalFilename}"
            VALUE "ProductName",      "${info.productName}"
            VALUE "ProductVersion",   "${versionText}"
            VALUE "Comments",         "${info.comment}"
            VALUE "SchemaVersion",    "${schemaVersion}"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x804, 1200
    END
END
`;
const rcPath = path.join(ROOT, '.build', 'version-info.rc');
writeFileSync(rcPath, rc, 'utf8');

console.log('定期购 · 版本资源已生成');
console.log('  ' + path.relative(ROOT, jsonPath) + '  产品=' + productName + ' 版本=' + versionText + ' 数据模型 v' + schemaVersion);
console.log('  ' + path.relative(ROOT, rcPath) + '  VERSIONINFO（080404b0 = 简体中文 / Unicode）');
export { info };
