#!/usr/bin/env node
/**
 * 定期购 · 零依赖静态服务器
 *   node server.mjs             → http://127.0.0.1:5173
 *   PORT=8080 node server.mjs   → 自定义端口
 *
 * 能力：正确 MIME（.js/.mjs 必须是 text/javascript）、目录默认 index.html、
 *       未知路径回退 index.html（支持 hash 深链接直接访问）、Cache-Control: no-store、
 *       路径穿越防护、HEAD 支持、优雅退出（SIGINT / SIGTERM）。
 * 仅使用 Node 内置模块，无任何外部依赖。
 */

import http from 'node:http';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';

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

/** 具有「静态资源」扩展名的请求：文件不存在时返回 404，而不是回退 index.html */
const ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.json', '.map', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.ico', '.woff', '.woff2', '.ttf', '.txt', '.webmanifest',
]);

const mimeOf = (filePath) => MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  if (res.req && res.req.method === 'HEAD') res.end();
  else res.end(payload);
}

function sendFile(req, res, filePath, status = 200) {
  const stat = { size: 0 };
  fs.stat(filePath).then((info) => {
    stat.size = info.size;
    res.writeHead(status, {
      'Content-Type': mimeOf(filePath),
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filePath)
      .on('error', () => {
        if (!res.headersSent) send(res, 500, '读取文件失败');
        else res.destroy();
      })
      .pipe(res);
  }).catch(() => {
    send(res, 500, '读取文件失败');
  });
}

/** 把 URL 路径解析为 ROOT 内的绝对路径，越界返回 null（路径穿越防护） */
function resolveSafePath(urlPath) {
  let decoded = '';
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch (error) {
    return null; // 非法百分号编码
  }
  if (decoded.includes('\0')) return null;
  const normalized = path.normalize(decoded).replace(/^([/\\])+/, '');
  // QA-14 修复：只暴露交付所需的前端资源——隐藏版本库、工具链、文档与服务器源码
  // （原实现仅做越界校验，导致 /.git/config、/server.mjs、/tools/validate.mjs 均可被直接下载）
  const segments = normalized.split(/[/\\]+/).filter(Boolean);
  const BLOCKED_DIRS = new Set(['.git', '.qa', '.qa-qa', 'node_modules', 'tools', 'docs']);
  const BLOCKED_FILES = new Set(['server.mjs', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', '.gitignore', '.gitattributes', 'README.md']);
  const blocked = segments.some((seg) => BLOCKED_DIRS.has(seg) || seg.startsWith('.')) ||
    (segments.length === 1 && BLOCKED_FILES.has(segments[0]));
  if (blocked) return null;
  const absolute = path.resolve(ROOT, normalized);
  const rootWithSep = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (absolute !== ROOT && !absolute.startsWith(rootWithSep)) return null;
  return absolute;
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, '仅支持 GET / HEAD');
    return;
  }

  const requestUrl = req.url || '/';
  const target = resolveSafePath(requestUrl);
  if (target === null) {
    send(res, 403, '禁止访问：路径越界或编码非法');
    return;
  }

  const indexPath = path.join(ROOT, 'index.html');

  try {
    const info = await fs.stat(target);
    if (info.isDirectory()) {
      const indexInDir = path.join(target, 'index.html');
      try {
        await fs.stat(indexInDir);
        sendFile(req, res, indexInDir);
        return;
      } catch (error) {
        send(res, 404, '目录下没有 index.html');
        return;
      }
    }
    sendFile(req, res, target);
    return;
  } catch (error) {
    // 文件不存在：静态资源 → 404；其余（页面深链接）→ 回退 index.html
    const ext = path.extname(target).toLowerCase();
    if (ASSET_EXTENSIONS.has(ext)) {
      send(res, 404, '静态资源不存在：' + path.relative(ROOT, target));
      return;
    }
    try {
      await fs.stat(indexPath);
      sendFile(req, res, indexPath, 200);
    } catch (indexError) {
      send(res, 404, '未找到 index.html，请确认在项目根目录启动服务');
    }
  }
});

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

server.listen(PORT, HOST, () => {
  const base = 'http://' + HOST + ':' + PORT;
  // 控制台横幅保持纯 ASCII：Windows cmd 默认代码页为 GBK(936)，而 Node 输出 UTF-8，中文会显示为乱码。
  // 网页界面与 HTTP 响应仍是完整中文（响应头已声明 charset=utf-8）。
  console.log('Shuangxiugou static server started (zero dependency, no build step)');
  console.log('  Local : ' + base + '/');
  for (const address of localAddresses()) console.log('  LAN   : http://' + address + ':' + PORT + '/');
  console.log('  Root  : ' + ROOT);
  console.log('  Cache : Cache-Control: no-store');
  console.log('  Stop  : Ctrl + C');
});

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用。请先关闭占用进程，或使用 PORT=其他端口 node server.mjs 启动。');
  } else {
    console.error('服务器启动失败：', error);
  }
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('\nShutting down static server...');
    server.close(() => process.exit(0));
  });
}
