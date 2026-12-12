import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { feishuScopes } from '../server/feishu-provider.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('手机逐份导入飞书文档，只将本人确认的摘录追加到已有 Shadow 草稿', { timeout: 70000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-feishu-browser-'));
  const assets = serveAssets(playerBuild);
  const reads = [], chatWrites = [], errors = [];
  const node = { space_id: '42', node_token: 'nApp', node_type: 'origin', obj_token: 'dApp', obj_type: 'docx', title: '合成课题' };
  let text = '浏览器测试正文，仅限本人。', suite;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && /\/(?:shadow\/(?:send|delegate)|ai\/analyze)$/.test(req.url)) chatWrites.push(req.url);
    return suite.handle(req, res, () => {
      const path = new URL(req.url, 'http://localhost').pathname;
      return assets(path === '/player/' ? '/index.html' : path.slice('/player'.length), req, res);
    });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  suite = createSuite({ env: {
    PLAYER_DATA_DIR: dir, COMMUNITY_ADMIN_EMAIL: 'tester@01player.test', COMMUNITY_ADMIN_PASSWORD: 'synthetic-browser-password',
    FEISHU_APP_ID: 'cli_synthetic', FEISHU_APP_SECRET: 'test-secret',
    FEISHU_REDIRECT_URI: origin + '/api/player/v1/feishu/callback', FEISHU_CLI_PATH: process.execPath,
  }, feishuAdapters: {
    async fetchOAuth(url) {
      return url.endsWith('/revoke') ? new Response('') :
        Response.json({ access_token: 'synthetic', token_type: 'Bearer', scope: feishuScopes.join(' '), expires_in: 7200 });
    },
    async runCli(exe, args) {
      const path = args[2]; reads.push(path);
      const data = path.endsWith('/spaces') ? { items: [{ space_id: '42', name: '课题空间' }] } :
        path.endsWith('/nodes') ? { items: [node] } : path.endsWith('/get_node') ? { node } : { content: text };
      return { stdout: JSON.stringify({ ok: true, data }) };
    },
  } });
  t.after(async () => {
    server.closeAllConnections(); await new Promise(ok => server.close(ok)); suite.close(); rmSync(dir, { recursive: true, force: true });
  });
  const browser = await launchBrowser(); t.after(() => browser.close());
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const login = await ctx.request.post(origin + '/api/community/login', { headers: { origin, 'X-Community-Request': '1' },
    data: { email: 'tester@01player.test', password: 'synthetic-browser-password' } });
  assert.ok(login.ok());
  const page = await ctx.newPage(); page.setDefaultTimeout(9000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://accounts.feishu.cn/**', async route => {
    const auth = new URL(route.request().url());
    const redirect = new URL(auth.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state: auth.searchParams.get('state'), code: 'synthetic-code' });
    await route.fulfill({ status: 302, headers: { location: redirect.href } });
  });
  const panel = page.locator('.feishu-knowledge');
  async function openPanel() {
    await page.evaluate(() => { location.hash = 'connections'; });
    await panel.waitFor();
    if (!(await panel.evaluate(el => el.open))) await panel.locator('summary').first().click();
  }
  const button = name => panel.getByRole('button', { name, exact: true });
  const draft = page.locator('.app[data-page=chat]').getByRole('textbox', { name: '给 Shadow 发消息' });
  await page.goto(origin + '/player/#connections'); await openPanel();
  await button('前往飞书授权').click();
  await button('选择知识空间').click(); await button('打开空间').click();
  assert.equal(reads.some(path => path.endsWith('raw_content')), false);
  await button('导入文档').click(); await button('查看').click(); await panel.locator('pre').waitFor();
  assert.equal(await panel.locator('pre').innerText(), text);
  const [file] = await Promise.all([page.waitForEvent('download'), button('导出').click()]);
  assert.equal(file.suggestedFilename(), '合成课题.json');

  await page.evaluate(() => { location.hash = 'chat'; });
  const original = '请帮我整理已有草稿。';
  await draft.fill(original);
  await openPanel(); await button('带入 Shadow 草稿').click();
  const dialog = page.getByRole('dialog'), quote = dialog.getByLabel('准备引用的片段');
  assert.equal(await quote.inputValue(), text);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(() => { location.hash = 'chat'; });
  assert.equal(await draft.inputValue(), original);
  assert.deepEqual(chatWrites, []);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM shadow_turns').get().n, 0);

  await draft.fill('微软文档：合成词');
  await openPanel(); await button('带入 Shadow 草稿').click();
  assert.ok(await dialog.getByRole('button',{name:'将摘录加入草稿'}).isDisabled());
  await dialog.getByText(/当前草稿是外部搜索指令/).waitFor();
  await dialog.getByRole('button', {name:'取消',exact:true}).click();
  await page.evaluate(() => { location.hash = 'chat'; });
  assert.equal(await draft.inputValue(),'微软文档：合成词');
  await draft.fill(original);
  await openPanel();
  text = '长篇记录'.repeat(1100) + '只引用本段。';
  await button('选择知识空间').click(); await button('打开空间').click(); await button('导入文档').click();
  await button('带入 Shadow 草稿').click(); assert.equal(await quote.inputValue(), '');
  await dialog.getByLabel('原文（可选中一段）').evaluate(el => el.setSelectionRange(el.value.length - 6, el.value.length));
  await dialog.getByRole('button', { name: '取选中的段落' }).click();
  assert.equal(await quote.inputValue(), '只引用本段。');
  await dialog.getByRole('button', { name: '将摘录加入草稿' }).click();
  await page.waitForFunction(() => document.querySelector('.app[data-page=chat] .shadow-compose textarea')?.value.endsWith('只引用本段。'));
  const combined = await draft.inputValue();
  assert.ok(combined.startsWith(original)); assert.match(combined, /课题空间 \/ 合成课题/);
  assert.match(combined, /只引用本段。$/); assert.doesNotMatch(combined, /长篇记录/);
  assert.deepEqual(chatWrites, []);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM shadow_turns').get().n, 0);

  await openPanel();
  assert.equal(await page.locator('.page-dock textarea').inputValue(), '', '私人摘录不能写入来源页面的输入栏');
  await button('撤销授权并断开').click(); await button('前往飞书授权').waitFor();
  await button('删除副本').click(); await button('确认删除').click(); await button('确认删除').waitFor({ state: 'detached' });
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM feishu_documents').get().n, 0);
  assert.deepEqual(errors, []);
});
