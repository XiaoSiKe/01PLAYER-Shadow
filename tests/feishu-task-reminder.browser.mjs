import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('读取指定飞书任务后，玩家可核对群名与完整消息，取消、单次发送和核对未确认回执', {timeout: 70000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-group-reminder-'));
  const assets = serveAssets(playerBuild);
  const sent = [], errors = [];
  let grantScopes, suite, ambiguous = false;
  const server = http.createServer((req, res) => suite.handle(req, res, () => {
    const path = new URL(req.url, 'http://localhost').pathname;
    return assets(path === '/player/' ? '/index.html' : path.slice('/player'.length), req, res);
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const tasks = ['确认周日共创活动场地', '核对活动报名表'].map((title, index) => ({
    record_id: 'recMock' + index,
    fields: {
      '任务名称': [{ type: 'text', text: title }],
      '负责人': [{ name: '林青' }], '状态': '进行中', '截止时间': Date.parse('2026-12-03T10:00:00Z'),
    },
  }));
  suite = createSuite({ env: {
    PLAYER_DATA_DIR: dir, COMMUNITY_ADMIN_EMAIL: 'sender@01player.test', COMMUNITY_ADMIN_PASSWORD: 'offline-browser-password',
    FEISHU_APP_ID: 'cli_fixture', FEISHU_APP_SECRET: 'synthetic', FEISHU_CLI_PATH: process.execPath,
    FEISHU_REDIRECT_URI: origin + '/api/player/v1/feishu/callback',
    FEISHU_TASK_TABLE_URL: 'https://demo.feishu.cn/base/baseMock?table=tblMock&view=vewMock',
    WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-fixture',
    WECOM_GROUP_NAME: '活动协作测试群', WECOM_SENDER_IDS: 'admin',
  }, feishuAdapters: {
    async fetchOAuth(url) {
      assert.equal(url, 'https://accounts.feishu.cn/oauth/v3/token');
      return Response.json({access_token: 'offline-user-token', token_type: 'Bearer', scope: grantScopes, expires_in: 7200});
    },
    async runCli(executable, args) {
      assert.equal(args[2], '/open-apis/bitable/v1/apps/baseMock/tables/tblMock/records/search');
      const {page_token} = JSON.parse(args[args.indexOf('--params') + 1]);
      const data = page_token
        ? { items: tasks.slice(1), has_more: false }
        : { items: tasks.slice(0, 1), has_more: true, page_token: 'page-two' };
      return {stdout: JSON.stringify({ok: true, data})};
    },
  }, wecomAdapters: {
    async fetchWebhook(url, options) {
      sent.push(JSON.parse(options.body));
      if (ambiguous) throw new Error('synthetic dropped connection');
      return Response.json({errcode: 0, errmsg: 'ok'});
    },
  }});
  t.after(async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); suite.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const ctx = await browser.newContext({ viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true });
  const login = await ctx.request.post(origin + '/api/community/login', {
    headers: {origin, 'X-Community-Request': '1'},
    data: {email: 'sender@01player.test', password: 'offline-browser-password'},
  });
  assert.ok(login.ok());
  const tab = await ctx.newPage();
  tab.setDefaultTimeout(7000);
  tab.on('pageerror', error => errors.push(error.message));
  await tab.route('https://accounts.feishu.cn/**', async route => {
    const auth = new URL(route.request().url());
    grantScopes = auth.searchParams.get('scope');
    assert.equal(grantScopes.split(' ').length, 5);
    const callback = new URL(auth.searchParams.get('redirect_uri'));
    callback.search = new URLSearchParams({state: auth.searchParams.get('state'), code: 'synthetic-code'});
    await route.fulfill({status: 200, contentType: 'text/html; charset=utf-8',
      body: '<a href="' + callback.href.replaceAll('&', '&amp;') + '">批准测试授权</a>'});
  });
  await tab.goto(origin + '/player/#connections');
  const panel = tab.locator('.feishu-knowledge');
  await panel.locator('summary').first().click();
  const optIn = panel.getByLabel('同时授权读取飞书任务清单');
  assert.equal(await optIn.isChecked(), false);
  await optIn.check();
  await panel.getByRole('button', {name: '前往飞书授权'}).click();
  await tab.getByRole('link', {name: '批准测试授权'}).click();
  await panel.getByRole('button', {name: '读取任务清单', exact: true}).click();
  const list = panel.getByRole('region', {name: '飞书任务清单'});
  await list.getByRole('button', {name: '加载更多任务'}).click();
  const first = list.getByRole('listitem').filter({hasText: '确认周日共创活动场地'});
  const second = list.getByRole('listitem').filter({hasText: '核对活动报名表'});
  const preview = row => row.getByRole('button', {name: '预览企微提醒'}).click();
  assert.match(await first.getByRole('link', {name: '打开飞书原记录'}).getAttribute('href'), /recMock0/);
  const dialog = tab.getByRole('dialog', {name: '企微群提醒'});
  await preview(first);
  await dialog.getByText('活动协作测试群').waitFor();
  const content = await dialog.getByLabel('将发送的消息').innerText();
  assert.match(content, /林青/);
  assert.match(content, /进行中/);
  assert.match(content, /2026-12-03/);
  assert.match(content, /recMock0/);
  if (process.env.SHADOW_SCREENSHOTS) {
    await tab.screenshot({path: join(process.env.SHADOW_SCREENSHOTS, '飞书任务与企微提醒.png'), animations: 'disabled'});
  }
  await dialog.getByRole('button', {name: '取消', exact: true}).click();
  assert.equal(sent.length, 0);
  await preview(first);
  await dialog.getByRole('button', {name: '确认发送到该群'}).evaluate(button => { button.click(); button.click(); });
  await dialog.getByText('企业微信已接收这条群提醒。').waitFor();
  assert.deepEqual(sent, [{msgtype: 'text', text: {content}}]);
  await dialog.getByRole('button', {name: '关闭提醒'}).click();
  await preview(first);
  await dialog.getByText('企业微信已接收这条群提醒。').waitFor();
  assert.equal(await dialog.getByRole('button', {name: '确认发送到该群'}).count(), 0);
  await dialog.getByRole('button', {name: '关闭提醒'}).click();
  await preview(first);
  await dialog.getByRole('button', {name: '再次准备提醒'}).click();
  await dialog.getByRole('button', {name: '确认发送到该群'}).waitFor();
  assert.equal(sent.length, 1);
  await dialog.getByRole('button', {name: '确认发送到该群'}).click();
  await dialog.getByText('企业微信已接收这条群提醒。').waitFor();
  await dialog.getByRole('button', {name: '关闭提醒'}).click();
  ambiguous = true;
  await preview(second);
  await dialog.getByRole('button', {name: '确认发送到该群'}).click();
  await dialog.getByText('未能确认送达，请先在目标群核对。').waitFor();
  await dialog.getByRole('button', {name: '关闭提醒'}).click();
  await preview(second);
  await dialog.getByText('未能确认送达，请先在目标群核对。').waitFor();
  assert.equal(await dialog.getByRole('button', {name: '确认发送到该群'}).count(), 0);
  assert.equal(sent.length, 3);
  assert.deepEqual(errors, []);
});
