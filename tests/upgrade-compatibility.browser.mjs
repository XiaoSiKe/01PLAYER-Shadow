import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('旧标签页在发布后可加载待办；慢网原生下拉保留焦点和选择，随后增强', { timeout: 40000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-upgrade-browser-'));
  const build = join(temp, 'build'), cache = join(temp, 'cache');
  cpSync(playerBuild, build, { recursive: true });
  cpSync(join(build, 'assets'), join(cache, 'assets'), { recursive: true });
  const email = 'upgrade@example.test', password = randomUUID();
  const suite = createSuite({ env: { PLAYER_DATA_DIR: join(temp, 'private'), COMMUNITY_ADMIN_EMAIL: email,
    COMMUNITY_ADMIN_PASSWORD: password, PLAYER_OPS_SCAN_ENABLED: '0' } });
  const assets = serveAssets(build, { assetCacheDir: cache });
  const server = http.createServer((req, res) => suite.handle(req, res, () =>
    assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await suite.stopOperations(); suite.close(); rmSync(temp, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext();
  const login = await context.request.post(origin + '/api/community/login', {
    headers: { origin, 'X-Community-Request': '1' }, data: { email, password },
  });
  assert.ok(login.ok());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  let releaseDownload;
  const held = new Promise(resolve => { releaseDownload = resolve; });
  t.after(() => releaseDownload());
  await page.route('**/ChoiceSelectControl-*.js', async route => { await held; await route.continue(); });
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.goto(origin + '/player/');
  await page.getByRole('banner').getByRole('button', { name: '日历', exact: true }).waitFor();
  // Simulate a release removing the previous chunk from current/dist. The
  // existing document must continue using the archived hash without reloading.
  for (const name of readdirSync(join(build, 'assets')).filter(name => name.startsWith('TaskList-')))
    renameSync(join(build, 'assets', name), join(temp, name));
  const oldChunk = page.waitForResponse(response => /\/TaskList-.*\.js$/.test(response.url()));
  await page.getByRole('banner').getByRole('button', { name: '日历', exact: true }).click();
  assert.equal((await oldChunk).status(), 200);
  await page.getByRole('button', { name: '添加计划', exact: true }).waitFor();
  await page.evaluate(() => { location.hash = 'settings-chat'; });
  const native = page.locator('select[aria-label="键盘发送方式"]');
  await native.waitFor(); await native.focus(); await native.selectOption('enter');
  const downloaded = page.waitForResponse(response => /\/ChoiceSelectControl-.*\.js$/.test(response.url()));
  releaseDownload();
  await downloaded;
  assert.equal(await native.inputValue(), 'enter');
  assert.equal(await native.evaluate(element => document.activeElement === element), true);
  await native.press('Tab');
  const enhanced = page.locator('button[aria-label="键盘发送方式"]');
  await enhanced.waitFor();
  assert.match(await enhanced.textContent(), /Enter 发送，Shift \+ Enter 换行/);
  assert.deepEqual(failures, []);
});
