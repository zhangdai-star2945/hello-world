/**
 * 双休购物 · 单文件 EXE 入口（CommonJS）
 * ------------------------------------------------------------------
 * 为什么是 .cjs：Node 的 SEA（Single Executable Application）**只支持 CommonJS 主脚本**，
 * ESM 入口会在运行时抛出 "Failed to load the ES module"。
 *
 * 本文件与 server.mjs 行为对齐（MIME / 目录默认 index.html / 深链接回退 / no-store /
 * 路径穿越防护 / HEAD / 优雅退出），唯一区别是**资源来自 exe 内嵌的 SEA assets**，
 * 而不是磁盘 —— 因此 exe 可以独立运行，不需要 src/ 与 index.html。
 */
'use strict';

const http = require('node:http');
const path = require('node:path');
const sea = require('node:sea');
const { spawn } = require('node:child_process');
const { networkInterfaces } = require('node:os');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** 具有静态资源扩展名的请求：资源不存在时返回 404，而不是回退 index.html */
const ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.json', '.map', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.ico', '.woff', '.woff2', '.ttf', '.txt', '.webmanifest',
]);

/** 与 server.mjs 保持一致：这些路径段一律禁止访问 */
const BLOCKED_SEGMENTS = new Set(['.git', '.qa', '.qa-qa', 'node_modules', 'tools', 'docs']);

const mimeOf = (filePath) => MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';

/* ------------------------------ 参数 ------------------------------ */

const argv = process.argv.slice(2);
const argValue = (name) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};
const PORT = Number(argValue('port') || process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const AUTO_OPEN = !(argv.includes('--no-open') || process.env.NO_OPEN === '1');

/* --------------------------- 内嵌资源层 --------------------------- */

const assetKeys = new Set(sea.getAssetKeys());
const assetCache = new Map();

/** 读取内嵌资源；不存在返回 null */
function readAsset(key) {
  if (assetCache.has(key)) return assetCache.get(key);
  let buf = null;
  if (assetKeys.has(key)) {
    try {
      buf = Buffer.from(sea.getRawAsset(key));
    } catch (error) {
      buf = null;
    }
  }
  assetCache.set(key, buf);
  return buf;
}

/**
 * 把 URL 路径规整为资源 key（POSIX 风格相对路径）。
 * 返回 null 表示编码非法或路径越界。
 */
function toAssetKey(urlPath) {
  let decoded = '';
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch (error) {
    return null; // 非法百分号编码
  }
  if (decoded.includes('\0')) return null;
  const unified = decoded.replace(/\\/g, '/');
  let rel = path.posix.normalize(unified).replace(/^\/+/, '');
  if (rel === '.' || rel === '') rel = 'index.html';
  if (rel.startsWith('..')) return null; // 越界
  if (rel.endsWith('/')) rel += 'index.html';
  const segments = rel.split('/').filter(Boolean);
  if (segments.some((seg) => BLOCKED_SEGMENTS.has(seg) || seg.startsWith('.'))) return null;
  return rel;
}

/* ------------------------------ 响应 ------------------------------ */

function send(req, res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(payload);
}

function sendAsset(req, res, key, status = 200) {
  const buf = readAsset(key);
  if (!buf) {
    send(req, res, 404, '静态资源不存在：' + key);
    return;
  }
  const payload = req.method === 'HEAD' ? Buffer.alloc(0) : buf;
  res.writeHead(status, {
    'Content-Type': mimeOf(key),
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(req, res, 405, '仅支持 GET / HEAD');
    return;
  }

  const key = toAssetKey(req.url || '/');
  if (key === null) {
    send(req, res, 403, '禁止访问：路径越界或编码非法');
    return;
  }

  if (assetKeys.has(key)) {
    sendAsset(req, res, key);
    return;
  }

  // 目录请求（如 /src/js）：尝试其下的 index.html
  if (!path.posix.extname(key)) {
    const dirIndex = key + '/index.html';
    if (assetKeys.has(dirIndex)) {
      sendAsset(req, res, dirIndex);
      return;
    }
  }

  // 静态资源缺失 → 404；其余（页面深链接）→ 回退 index.html
  if (ASSET_EXTENSIONS.has(path.posix.extname(key).toLowerCase())) {
    send(req, res, 404, '静态资源不存在：' + key);
    return;
  }
  if (assetKeys.has('index.html')) {
    sendAsset(req, res, 'index.html');
    return;
  }
  send(req, res, 404, '应用资源缺失，请重新构建 exe');
});

/* ---------------------------- 启动逻辑 ---------------------------- */

function localAddresses() {
  const out = [];
  const nets = networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

function openBrowser(url) {
  try {
    const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    /* 打不开浏览器不影响服务本身 */
  }
}

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.log('Port ' + PORT + ' is already in use - assuming the app is already running.');
    console.log('Opening http://' + HOST + ':' + PORT + '/ ...');
    if (AUTO_OPEN) openBrowser('http://' + HOST + ':' + PORT + '/');
    setTimeout(() => process.exit(0), 800);
    return;
  }
  console.error('Server failed to start:', error);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const base = 'http://' + HOST + ':' + PORT;
  // 控制台横幅保持纯 ASCII：Windows cmd 默认代码页为 GBK(936)，Node 输出 UTF-8 会显示为乱码
  console.log('Shuangxiugou - standalone build');
  console.log('  Local  : ' + base + '/');
  for (const address of localAddresses()) console.log('  LAN    : http://' + address + ':' + PORT + '/');
  console.log('  Assets : ' + assetKeys.size + ' embedded files');
  console.log('  Stop   : Ctrl + C  (or close this window)');
  if (AUTO_OPEN) {
    console.log('  Opening browser ...');
    openBrowser(base + '/');
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('\nShutting down ...');
    server.close(() => process.exit(0));
  });
}
