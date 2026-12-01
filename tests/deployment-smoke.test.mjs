import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { verifyDeployment } from '../deploy/smoke.mjs';

const html = '<html><script src="/player/assets/app.js"></script><link href="/player/assets/app.css"></html>';
async function fixture(t, options = {}) {
  const server = http.createServer((req, res) => {
    const json = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
    if (req.url === '/player/') return res.end(options.stale ? 'old build' : html);
    if (req.url.startsWith('/player/assets/')) {
      res.statusCode = options.missingAsset ? 404 : 200;
      res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : 'application/javascript');
      return res.end('/* built asset */');
    }
    res.setHeader('Cache-Control', options.cacheable ? 'public, max-age=60' : 'no-store');
    if (req.url === '/api/community/health') return json({ status: 'ok', demo: false });
    if (req.url === '/api/player/v1/voice/ready') {
      res.statusCode = options.voiceCode ?? 200;
      return json({ status: options.voiceStatus ?? 'ready' });
    }
    if (req.url === '/api/community/session') return json({ user: null });
    if (req.url === '/api/player/v1/state') {
      res.statusCode = options.publicState ? 200 : 401;
      return json({});
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('部署验收贯穿当前网页、静态资源、身份存储和匿名隔离', async t => {
  const site = await fixture(t);
  assert.deepEqual(await verifyDeployment(site, html), {
    site, matchedBuild: true, assets: 2, storage: 'ok', voice: 'ready', privateState: 401,
  });
});

test('识别引擎尚未预热或模型缺失时，网页健康仍不能通过发布和站外验收', async t => {
  await assert.rejects(verifyDeployment(await fixture(t, {voiceCode:503, voiceStatus:'missing'}), html), /recognizer/);
  await assert.rejects(verifyDeployment(await fixture(t, {voiceStatus:'warming'})), /recognizer/);
});

test('站外定时探测无需构建包，仍检查资源与匿名隔离', async t => {
  const site = await fixture(t);
  assert.equal((await verifyDeployment(site)).matchedBuild, false);
  await assert.rejects(verifyDeployment(await fixture(t, { publicState: true })), /reject anonymous/);
});

test('旧版本网页不会被健康接口的成功掩盖', async t => {
  await assert.rejects(verifyDeployment(await fixture(t, { stale: true }), html), /verified build/);
});

test('静态资源缺失会阻止发布通过', async t => {
  await assert.rejects(verifyDeployment(await fixture(t, { missingAsset: true }), html), /Missing public asset/);
});

test('匿名私有接口放行或身份响应可缓存会阻止发布通过', async t => {
  await assert.rejects(verifyDeployment(await fixture(t, { publicState: true }), html), /reject anonymous/);
  await assert.rejects(verifyDeployment(await fixture(t, { cacheable: true }), html), /no-store/);
});
