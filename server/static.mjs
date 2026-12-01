import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { within } from './paths.mjs';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

async function openAsset(dir, path) {
  const file = resolve(dir, '.' + path);
  if (!within(dir, file)) return null;
  try {
    const [root, target] = await Promise.all([realpath(dir), realpath(file)]);
    if (!within(root, target)) return null;
    return await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR'].includes(error.code)) return null;
    throw error;
  }
}

// Prefer an explicitly accepted codec. A browser can opt out of any representation.
function assetEncodings(header = '') {
  const weights = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const match = item.trim().match(/^(br|gzip|identity|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/);
    if (match) weights.set(match[1], Number(match[2] ?? 1));
  }
  const wildcard = weights.get('*');
  const weight = name => weights.get(name) ?? (name === 'identity'
    ? wildcard === 0 ? 0 : 0.0001
    : wildcard ?? 0);
  return ['br', 'gzip', 'identity'].filter(name => weight(name) > 0).sort((a, b) => weight(b) - weight(a));
}

const immutableAsset = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:m?js|css|woff2|png|svg|webp|jpe?g)$/;

export function serveAssets(dir, { website = false, assetCacheDir } = {}) {
  let entry;
  return async (path, req, res) => {
    let source = dir;
    let file = await openAsset(source, path);
    if (!file && !website && assetCacheDir && immutableAsset.test(path)) {
      source = assetCacheDir;
      file = await openAsset(source, path);
    }
    let streaming = false;
    try {
      let info = await file?.stat();
      if (!info?.isFile()) {
        const fallback = website && path === '/index.html' && new URL(req.url, 'http://localhost').pathname === '/';
        if (fallback) res.writeHead(302, { Location: '/player/' });
        else res.writeHead(404);
        return res.end();
      }
      const negotiate = !website && /^\/assets\/[^/]+-[\w-]{8}\.(?:m?js|css)$/.test(path);
      let encoding;
      if (negotiate) {
        res.setHeader('Vary', 'Accept-Encoding');
        for (const type of assetEncodings(req.headers['accept-encoding'])) {
          if (type === 'identity') { encoding = type; break; }
          const compressed = await openAsset(source, path + (type === 'br' ? '.br' : '.gz'));
          if (!compressed) continue;
          const compressedInfo = await compressed.stat();
          if (!compressedInfo.isFile()) { await compressed.close(); continue; }
          await file.close();
          file = compressed;
          info = compressedInfo;
          encoding = type;
          break;
        }
        if (!encoding) {
          res.writeHead(406);
          return res.end();
        }
      }
      const inject = website && path === '/index.html';
      const tag = 'W/"' + [info.ino, info.size, info.mtimeMs, inject ? 'player' : encoding ?? 'file'].join('-') + '"';
      const headers = {
        ETag: tag,
        'Content-Type': types[extname(path)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': /\/assets\/[^/]+-[\w-]{8}\.[^.]+$/.test(path)
          ? 'public, max-age=31536000, immutable' : 'no-cache',
      };
      if (encoding && encoding !== 'identity') headers['Content-Encoding'] = encoding;
      if (!website && path === '/index.html')
        headers['Content-Security-Policy'] = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";
      const matches = req.headers['if-none-match']?.split(',').some(value => {
        const candidate = value.trim();
        return candidate === '*' || candidate.replace(/^W\//, '') === tag.slice(2);
      });
      if (matches) {
        res.writeHead(304, headers);
        return res.end();
      }
      let html;
      if (inject) {
        if (entry?.tag !== tag) {
          const bytes = file.readFile('utf8')
            .then(text => Buffer.from(text.replace('<head>', '<head><meta name="01player-app" content="/player/">')))
            .catch(error => {
              if (entry?.bytes === bytes) entry = undefined;
              throw error;
            });
          entry = { tag, bytes };
        }
        html = await entry.bytes;
      }
      if (res.destroyed) return;
      headers['Content-Length'] = html?.length ?? info.size;
      res.setTimeout(30000, () => res.destroy());
      res.writeHead(200, headers);
      if (req.method === 'HEAD' || html) return res.end(req.method === 'HEAD' ? undefined : html);
      // Metadata and bytes come from the same open file, including during atomic deploys.
      const stream = file.createReadStream();
      streaming = true;
      res.once('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
    } finally {
      if (!streaming) await file?.close();
    }
  };
}
