import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serveAssets } from '../server/static.mjs';
import { checkStorageLocation, checkAssetCacheLocation } from '../server/paths.mjs';

test('官网构建原子更新后的正文、长度与缓存标识一致；手机入口仍可独立访问', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), '01player-static-'));
  const website = serveAssets(dir, { website: true });
  const mobile = serveAssets(dir);
  const index = join(dir, 'index.html');
  const server = http.createServer((req, res) => {
    const send = req.url === '/player/' ? mobile : website;
    send('/index.html', req, res).catch(error => res.destroy(error));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(origin, { redirect: 'manual' })).headers.get('Location'), '/player/');
  await writeFile(index, '<head></head>第一版');
  const page = await fetch(origin);
  const tag = page.headers.get('etag');
  const body = await page.text();
  assert.match(body, /01player-app/);
  const head = await fetch(origin, { method: 'HEAD' });
  assert.equal(Number(head.headers.get('content-length')), Buffer.byteLength(body));
  assert.equal(await head.text(), '');
  assert.equal((await fetch(origin, { headers: { 'If-None-Match': tag } })).status, 304);
  await writeFile(index + '.new', '<head></head>第二版');
  await rename(index + '.new', index);
  const fresh = await fetch(origin, { headers: { 'If-None-Match': tag } });
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.headers.get('etag'), tag);
  assert.match(await fresh.text(), /第二版/);
  const player = await fetch(origin + '/player/');
  assert.match(player.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.doesNotMatch(await player.text(), /01player-app/);
});

test('启动检查区分私有存储和构建目录，也支持尚未创建的路径', async (t) => {
  const base = await mkdtemp(join(tmpdir(), '01player-static-paths-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const assets = join(base, 'public');
  await mkdir(assets);
  const exposed = [assets, join(base, 'dist')];
  checkStorageLocation(join(base, 'personal'), exposed);
  assert.throws(() => checkStorageLocation(join(assets, 'not-yet-created'), exposed), /公开目录之外/);
});

test('玩家静态包协商 br 与 gzip，复用正确的缓存变体并兼容旧构建', async t => {
  const dir = await mkdtemp(join(tmpdir(), '01player-encoding-'));
  const send = serveAssets(dir);
  await mkdir(join(dir, 'assets'));
  const url = '/assets/app-12345678.js';
  const original = 'const 消息 = "玩家账本";';
  const { brotliCompressSync, gzipSync } = await import('node:zlib');
  const file = join(dir, url);
  await writeFile(file, original);
  const server = http.createServer((req, res) => send(url, req, res).catch(e => res.destroy(e)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(dir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + server.address().port + url;
  const get = (accept, opts = {}) => fetch(origin, { ...opts, headers: { 'Accept-Encoding': accept, ...opts.headers } });
  assert.equal(await (await get('br,gzip')).text(), original);
  await writeFile(file + '.br', brotliCompressSync(Buffer.from(original)));
  await writeFile(file + '.gz', gzipSync(Buffer.from(original)));
  const br = await get('br,gzip');
  assert.equal(br.headers.get('Content-Encoding'), 'br');
  assert.equal(br.headers.get('Vary'), 'Accept-Encoding');
  assert.equal(await br.text(), original);
  const tag = br.headers.get('ETag');
  const gzip = await get('br;q=0,gzip', { headers: { 'If-None-Match': tag } });
  assert.equal(gzip.status, 200);
  assert.equal(gzip.headers.get('Content-Encoding'), 'gzip');
  assert.equal(await gzip.text(), original);
  const head = await get('br', { method: 'HEAD' });
  assert.equal(head.headers.get('Content-Length'), br.headers.get('Content-Length'));
  assert.equal(await head.text(), '');
  const cached = await get('br', { headers: { 'If-None-Match': tag } });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('Vary'), 'Accept-Encoding');
  const plain = await get('identity;q=1,gzip;q=0.3');
  assert.equal(plain.headers.get('Content-Encoding'), null);
  assert.equal(await plain.text(), original);
  assert.equal((await get('*;q=0')).status, 406);
});

test('发布后旧页面继续读取受控缓存中的哈希资源，私有路径和外部软链接不可读取', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shadow-old-assets-'));
  const current = join(root, 'current'), cache = join(root, 'cache');
  await mkdir(join(current, 'assets'), { recursive: true });
  await mkdir(join(cache, 'assets'), { recursive: true });
  const old = '/assets/TaskList-12345678.js';
  const body = 'export const oldTaskList = true;';
  const { gzipSync } = await import('node:zlib');
  await writeFile(join(cache, old), body);
  await writeFile(join(cache, old + '.gz'), gzipSync(body));
  await writeFile(join(cache, 'secret.json'), 'private');
  await writeFile(join(root, 'private.txt'), 'private');
  await symlink(join(root, 'private.txt'), join(cache, 'assets/escape-12345678.js'));
  const send = serveAssets(current, { assetCacheDir: cache });
  const server = http.createServer((req, res) => send(req.url, req, res).catch(e => res.destroy(e)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(root, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(origin + old, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.match(response.headers.get('cache-control'), /immutable/);
  assert.equal(await response.text(), body);
  assert.equal((await fetch(origin + old, { method: 'HEAD' })).status, 200);
  for (const path of ['/secret.json', '/assets/secret.json', '/assets/escape-12345678.js'])
    assert.equal((await fetch(origin + path)).status, 404, path);
  await writeFile(join(current, old), 'current wins');
  assert.equal(await (await fetch(origin + old, { headers: { 'Accept-Encoding': 'identity' } })).text(), 'current wins');
});

test('公共资源缓存不能与私人实例或备份互相嵌套', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shadow-cache-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const instance = { dir: join(root, 'personal'), backupRoot: join(root, 'backups') };
  checkAssetCacheLocation(join(root, 'cache'), instance);
  assert.throws(() => checkAssetCacheLocation(root, instance), /私人实例/);
  assert.throws(() => checkAssetCacheLocation(join(instance.dir, 'cache'), instance), /私人实例/);
  assert.throws(() => checkAssetCacheLocation(join(instance.backupRoot, 'cache'), instance), /备份/);
});
