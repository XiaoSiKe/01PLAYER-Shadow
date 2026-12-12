import { serveSiteContent } from '../community/server/site-content.mjs';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createSuite } from './api.mjs';
import { serveMaintenance } from './maintenance.mjs';
import { paths, root, playerBuild, websiteBuild, officialSource, frontendFiles, checkStorageLocation, checkAssetCacheLocation } from './paths.mjs';
import { serveAssets } from './static.mjs';

const development = process.argv.includes('--dev');
const lan = process.argv.includes('--lan');
function cliOption(name) {
  const inline = process.argv.find(argument => argument.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}
const cliHost = cliOption('--host');
const cliPort = cliOption('--port');
const host = (cliHost === '' ? '0.0.0.0' : cliHost) || process.env.HOST || (lan ? '0.0.0.0' : '127.0.0.1');
const port = Number(cliPort || process.env.PORT || 4186);
if (!development && !existsSync(join(playerBuild, 'index.html'))) {
  console.error('请先运行 npm run build。');
  process.exit(1);
}
if (process.env.PLAYER_DEMO === '1' && !['127.0.0.1', '::1', 'localhost'].includes(host))
  throw Error('演示账号仅供本机使用；手机预览请使用个人模式。');
if (development) {
  const p = paths();
  const exposed = [...frontendFiles, officialSource];
  checkStorageLocation(p.dir, exposed);
  checkStorageLocation(p.backupRoot, exposed);
}
const assetCacheDir = process.env.PLAYER_ASSET_CACHE_DIR;
if (assetCacheDir) checkAssetCacheLocation(assetCacheDir);
const suite = createSuite();
void suite.prewarmVoice().then(ready => {
  if (!ready && process.env.NODE_ENV === 'production')
    console.warn('[voice] 运行账号找不到语音环境或模型，请核对 PLAYER_ASR_HOME 并运行 npm run setup:voice。');
}).catch(() => console.warn('[voice] 语音引擎预热失败，请以运行账号执行 npm run setup:voice -- --check。'));
let vite, stopControl;
const playerAssets = serveAssets(playerBuild, { assetCacheDir });
const websiteAssets = serveAssets(websiteBuild, { website: true });
const server = http.createServer(
  {
    headersTimeout: 15000,
    requestTimeout: 120000,
    connectionsCheckingInterval: 5000,
    keepAliveTimeout: 5000,
    maxHeaderSize: 16384,
  },
  (req, res) =>
    serveSiteContent(req, res, () => suite.handle(req, res, () => {
        if (!['GET', 'HEAD'].includes(req.method)) {
          res.writeHead(405);
          res.end();
          return;
        }
        let path;
        try {
          path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        } catch {
          res.writeHead(400);
          res.end();
          return;
        }
        if (path.includes('\0')) {
          res.writeHead(400);
          res.end();
          return;
        }
        if (path === '/' || path === '/player') {
          res.writeHead(302, { Location: '/player/' });
          res.end();
          return;
        }
        if (['/operations','/operations/','/admin','/admin/','/admin/monitoring'].includes(path)) {
          res.writeHead(302,{ Location:'/player/#operations', 'Cache-Control':'no-store' });
          res.end();
          return;
        }
        if (path.startsWith('/player/')) {
          if (vite) return vite.middlewares(req, res);
          const requested = path.slice('/player'.length);
          return playerAssets(
            requested === '/' || !extname(requested) ? '/index.html' : requested,
            req,
            res,
          );
        }
        if (!path.startsWith('/api/'))
          return websiteAssets(
            path === '/community' || !extname(path) ? '/index.html' : path,
            req,
            res,
          );
        res.writeHead(404);
        res.end();
      }))
      .catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }),
);
server.maxConnections = 1024;
server.maxRequestsPerSocket = 1000;
const statsTimer =
  process.env.PLAYER_TRAFFIC_LOG === '1'
    ? setInterval(() => {
        console.info(
          '[player:traffic]',
          JSON.stringify({ ...suite.traffic.snapshot(), rssBytes: process.memoryUsage.rss() }),
        );
      }, 60000).unref()
    : undefined;
try {
  if (development) {
    const { createServer } = await import('vite');
    vite = await createServer({
      root,
      configFile: join(root, 'vite.config.mjs'),
      server: {
        middlewareMode: true,
        hmr: { server },
        fs: {
          strict: true,
          allow: [...frontendFiles, officialSource],
          deny: [
            '.env',
            '.env.*',
            '*.{crt,pem}',
            '**/.git/**',
            '**/.local/**',
            '**/server/**',
            '**/tests/**',
            '**/*.sqlite*',
            '**/keys.bin',
            '**/community.json',
            '**/admin.local.json',
          ],
        },
      },
    });
  }
  stopControl = await serveMaintenance(suite.paths, suite.db);
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, host, ok);
  });
  suite.startOperations();
} catch (e) {
  await vite?.close();
  await stopControl?.();
  suite.close();
  throw e;
}
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  clearInterval(statsTimer);
  const deadline = setTimeout(() => server.closeAllConnections(), 30000).unref();
  const drained = await Promise.allSettled([
    new Promise((ok, fail) => server.close(error=>error ? fail(error) : ok())),
    Promise.resolve().then(stopControl), suite.traffic.whenIdle(), Promise.resolve().then(suite.stopOperations),
  ]);
  clearTimeout(deadline);
  const released = await Promise.allSettled([Promise.resolve().then(()=>vite?.close()), Promise.resolve().then(suite.close)]);
  const failed=[...drained,...released].some(result=>result.status==='rejected');
  if (failed) console.error('服务停止时有资源未能正常关闭。');
  process.exit(failed ? 1 : 0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const boundPort = server.address().port;
console.log('零一玩家 Shadow 网页版  http://127.0.0.1:' + boundPort + '/player/');
if (host === '0.0.0.0')
  for (const net of Object.values(networkInterfaces()).flat())
    if (
      net.family === 'IPv4' &&
      !net.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(net.address)
    )
      console.log('局域网  http://' + net.address + ':' + boundPort + '/player/');
