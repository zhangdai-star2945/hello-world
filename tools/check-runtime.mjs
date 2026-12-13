#!/usr/bin/env node
/**
 * 定期购 · 交付文件夹「运行必需性」校验
 * ------------------------------------------------------------------
 * 目标：证明 交付/ 里**每一个文件都是运行链路真正需要的**，且运行链路不缺文件。
 * 方法：从 index.html 出发做依赖可达性分析（静态 import / 动态 import() / CSS @import / url()），
 *       与文件夹实际内容比对，输出三类结论：
 *         [必需] 被运行链路引用
 *         [多余] 在文件夹里但没有任何引用 —— 属于中间产物或死代码，应当移除
 *         [缺失] 被引用但文件夹里没有 —— 会导致运行时报错
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(ROOT, '..', '交付');

if (!existsSync(DIST)) {
  console.error('✗ 未找到 交付/ 文件夹，请先运行 node tools/make-dist.mjs');
  process.exit(2);
}

const rel = (abs) => path.relative(DIST, abs).split(path.sep).join('/');
const reachable = new Set();
const missing = new Set();
const queue = [];

function enqueue(fromAbs, spec) {
  if (!spec || /^(https?:)?\/\//.test(spec) || spec.startsWith('data:') || spec.startsWith('#')) return;
  const clean = spec.split('?')[0].split('#')[0];
  if (!clean) return;
  // 站点绝对路径（/src/...）解析到交付夹根；相对路径解析到引用方文件所在目录
  const abs = clean.startsWith('/')
    ? path.resolve(DIST, '.' + clean)
    : path.resolve(path.dirname(fromAbs), clean);
  if (!abs.startsWith(DIST)) return;
  const r = rel(abs);
  if (reachable.has(r) || queue.includes(abs)) return;
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    missing.add(r + '   (被 ' + rel(fromAbs) + ' 引用)');
    return;
  }
  queue.push(abs);
}

// 入口
reachable.add('index.html');
queue.push(path.join(DIST, 'index.html'));

// 前置类必须排除「连字符」：`data-import'` / `data-export` 这类字符串/注释会被误判成裸 import。
// （2026-12-13 实证：`[^\w.]` 会把 `data-backup-card.js` 里的 `data-import'` 当成 import 语句）
const IMPORT_RE = /(?:^|[^\w.\-])(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /(?:^|[^\w.\-])import\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const HTML_REF_RE = /(?:src|href)\s*=\s*['"]([^'"]+)['"]/g;
const CSS_IMPORT_RE = /@import\s+(?:url\()?['"]([^'"]+)['"]/g;
const CSS_URL_RE = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
/**
 * 运行时取数引用：fetch('./src/assets/version.json') / new URL('./assets/x.json', ...)
 * 这类资源不在模块图与 HTML 链接里，但确实是运行链路的一部分
 * （个人中心的「关于」会读 version.json 展示构建版本）。
 */
const RUNTIME_FETCH_RE = /fetch\s*\(\s*['"]([^'"]+)['"]/g;

while (queue.length) {
  const abs = queue.shift();
  const me = rel(abs);
  reachable.add(me);
  const ext = path.extname(abs).toLowerCase();
  const src = readFileSync(abs, 'utf8');

  if (ext === '.html') {
    for (const m of src.matchAll(HTML_REF_RE)) enqueue(abs, m[1]);
  } else if (ext === '.css') {
    for (const m of src.matchAll(CSS_IMPORT_RE)) enqueue(abs, m[1]);
    for (const m of src.matchAll(CSS_URL_RE)) enqueue(abs, m[1]);
  } else if (ext === '.js' || ext === '.mjs') {
    for (const m of src.matchAll(IMPORT_RE)) enqueue(abs, m[1]);
    for (const m of src.matchAll(BARE_IMPORT_RE)) enqueue(abs, m[1]);
    for (const m of src.matchAll(DYNAMIC_IMPORT_RE)) enqueue(abs, m[1]);
    // 运行时按路径取用的资源：如 fetch('./src/assets/version.json')。
    // 这类引用不在 import/链接图里，静态分析看不到，必须显式识别，
    // 否则会把"确实被页面用到的数据文件"误判成多余文件。
    for (const m of src.matchAll(RUNTIME_FETCH_RE)) enqueue(abs, m[1]);
  }
}

// 文件夹实际内容
const actual = readdirSync(DIST, { recursive: true })
  .map((e) => path.join(DIST, e))
  .filter((p) => statSync(p).isFile())
  .map(rel)
  .sort();

// 非运行资源：面向用户的说明文档不计入"运行链路"，单独列出
const NON_CODE = new Set(['使用说明.txt', '定期购.exe', '启动定期购.bat', 'server.mjs']);
const codeFiles = actual.filter((f) => !NON_CODE.has(f));

const extra = codeFiles.filter((f) => !reachable.has(f));
const missingList = Array.from(missing);

console.log('入口：index.html');
console.log('');
console.log('【运行链路可达的文件】' + (codeFiles.length - extra.length) + ' / ' + codeFiles.length);
for (const f of codeFiles.filter((x) => reachable.has(x))) {
  const size = statSync(path.join(DIST, f)).size;
  console.log('  ✓ ' + f.padEnd(42) + String(size).padStart(7) + ' B');
}
console.log('');
console.log('【非代码的运行/交付文件】');
for (const f of actual.filter((x) => NON_CODE.has(x))) {
  const size = statSync(path.join(DIST, f)).size;
  console.log('  · ' + f.padEnd(42) + (size > 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : (size / 1024).toFixed(1) + ' KB'));
}
console.log('');
if (extra.length) {
  console.log('【多余：在文件夹里但没有任何引用 —— 应移除】');
  for (const f of extra) console.log('  ✗ ' + f);
} else {
  console.log('【多余文件】无 —— 文件夹里每个文件都是运行链路需要的');
}
console.log('');
if (missingList.length) {
  console.log('【缺失：被引用但文件不存在 —— 会运行时报错】');
  for (const f of missingList) console.log('  ✗ ' + f);
} else {
  console.log('【缺失文件】无 —— 运行链路完整');
}
console.log('');
const ok = extra.length === 0 && missingList.length === 0;
console.log(ok ? '✓ 结论：交付/ 恰好包含运行所需的全部文件' : '✗ 结论：需要处理上述条目');
process.exit(ok ? 0 : 1);
