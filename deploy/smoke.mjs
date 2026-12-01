import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function verifyDeployment(origin, expectedIndex) {
  const base = new URL(origin);
  const get = path => fetch(new URL(path, base), { signal: AbortSignal.timeout(15000) });
  const page = await get('/player/');
  assert.equal(page.status, 200, 'Shadow page must load');
  const html = await page.text();
  if (expectedIndex !== undefined) assert.equal(html, expectedIndex, 'Public page does not match the verified build');
  const assets = [...new Set([...html.matchAll(/\b(?:src|href)="([^"]+\.(?:js|css))"/g)]
    .map(match => new URL(match[1], base))
    .filter(url => url.origin === base.origin && url.pathname.startsWith('/player/assets/'))
    .map(url => url.pathname))];
  assert.ok(assets.some(path => path.endsWith('.js')), 'Build has no application script');
  for (const path of assets) {
    const asset = await get(path);
    assert.equal(asset.status, 200, 'Missing public asset: ' + path);
    assert.match(asset.headers.get('content-type') || '', path.endsWith('.css') ? /text\/css/i : /javascript/i);
    assert.ok((await asset.arrayBuffer()).byteLength > 0, 'Empty public asset: ' + path);
  }
  const health = await get('/api/community/health');
  assert.equal(health.status, 200, 'Identity storage is unavailable');
  const status = await health.json();
  assert.equal(status.status, 'ok');
  assert.equal(status.demo, false, 'Production must not use demonstration data');
  const voice = await get('/api/player/v1/voice/ready');
  assert.equal(voice.status, 200, 'Speech recognizer has not passed warmup');
  assert.match(voice.headers.get('cache-control') || '', /no-store/i);
  assert.equal((await voice.json()).status, 'ready', 'Speech recognizer has not passed warmup');
  const session = await get('/api/community/session');
  assert.equal(session.status, 200);
  assert.match(session.headers.get('cache-control') || '', /no-store/i);
  assert.equal((await session.json()).user, null, 'Anonymous request inherited an identity');
  const state = await get('/api/player/v1/state');
  assert.equal(state.status, 401, 'Private API must reject anonymous access');
  assert.match(state.headers.get('cache-control') || '', /no-store/i);
  await state.arrayBuffer();
  return { site: base.origin, matchedBuild: expectedIndex !== undefined, assets: assets.length, storage: 'ok', voice: 'ready', privateState: 401 };
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const site = new URL(process.argv[2]);
    assert.equal(site.protocol, 'https:', 'Production verification requires HTTPS');
    const expectedIndex = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
    console.log(JSON.stringify(await verifyDeployment(site, expectedIndex)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
