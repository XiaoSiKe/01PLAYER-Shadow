import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { createFeishu } from '../server/feishu.mjs';
import { feishuScopes } from '../server/feishu-provider.mjs';
import { configureTaskTable, taskScope } from '../server/feishu-tasks.mjs';

const tableUrl = 'https://team.feishu.cn/base/testBase?table=tbl123&view=vew123';
const scopesWithTasks = [...feishuScopes, taskScope];
const check = () => {};
const due = Date.UTC(2026, 11, 1, 5, 30);
const fields = { 标题: [{ type: 'text', text: '验收' }, { type: 'text', text: '任务' }],
  负责人: [{ name: '玩家甲', email: 'private@example.invalid' }, { name: '玩家乙' }],
  截止时间: due, 状态: '进行中', 私用字段: '不能共享' };

function fixture(t) {
  const db = openStore(':memory:'), key = randomBytes(32);
  t.after(() => db.close());
  for (const owner of ['alice', 'bob']) ensurePlayer(db, owner);
  const calls = [];
  const pages = new Map([
    ['', { items: [{ record_id: 'recA', fields, record_url: 'https://unrelated.invalid/leak' }],
      has_more: true, page_token: 'page:2' }],
    ['page:2', { items: [{ record_id: 'recB', fields: { 标题: '第二项' } }], has_more: false }],
  ]);
  let expectedScopes, onRead;
  const env = { FEISHU_TASK_TABLE_URL: tableUrl, FEISHU_TASK_TITLE_FIELD: '标题', FEISHU_APP_ID: 'cli_test',
    FEISHU_APP_SECRET: 'synthetic-secret', FEISHU_REDIRECT_URI: 'http://localhost/api/player/v1/feishu/callback',
    FEISHU_CLI_PATH: process.execPath };
  const adapters = {
    async fetchOAuth(url, options) {
      if (url.endsWith('/revoke')) return new Response('');
      assert.ok(url.endsWith('/oauth/v3/token'));
      return Response.json({ token_type: 'Bearer', expires_in: 300, scope: expectedScopes.join(' '),
        access_token: 'fake-user-' + options.body.get('code') });
    },
    async runCli(exe, args, options) {
      const [api, method, path, queryFlag, queryJson, bodyFlag, bodyJson, ...flags] = args;
      assert.deepEqual([api, method, path, queryFlag, bodyFlag, ...flags],
        ['api', 'POST', '/open-apis/bitable/v1/apps/testBase/tables/tbl123/records/search',
         '--params', '--data', '--as', 'user', '--format', 'json']);
      const query = JSON.parse(queryJson), body = JSON.parse(bodyJson);
      calls.push({ query, body, token: options.env.LARKSUITE_CLI_USER_ACCESS_TOKEN });
      if (onRead) await onRead();
      return { stdout: JSON.stringify({ ok: true, data: pages.get(query.page_token ?? '') }) };
    },
  };
  const client = createFeishu({ db, key, env, adapters });
  const action = (owner, action, body = {}) => client.action({ owner, action, body, session: owner, reqKey: randomUUID(), check });
  async function authorize(owner, includeTasks, grant = includeTasks ? scopesWithTasks : feishuScopes) {
    expectedScopes = grant;
    const auth = new URL((await action(owner, 'start', { includeTasks })).authorizationUrl);
    assert.equal(auth.searchParams.get('scope'), (includeTasks ? scopesWithTasks : feishuScopes).join(' '));
    const query = new URLSearchParams({ code: owner, state: auth.searchParams.get('state') });
    return client.callback(owner, owner, query, check, check);
  }
  return { db, env, key, adapters, client, calls, action, authorize, pages, onRead: cb => onRead = cb };
}

test('仅在选择额外只读权限后查询固定飞书视图，字段和页面均按授权收窄', async t => {
  const f = fixture(t);
  assert.equal(await f.authorize('alice', false), 'connected');
  assert.equal(f.client.status('alice').taskAuthorized, false);
  await assert.rejects(f.action('alice','tasks'), { status: 403 });
  await f.action('alice', 'disconnect');
  assert.equal(await f.authorize('alice', true, feishuScopes), 'failed');
  assert.equal(await f.authorize('alice', false, scopesWithTasks), 'failed');
  assert.equal(await f.authorize('alice', true), 'connected');
  const status = f.client.status('alice');
  assert.equal(status.taskSetup, ''); assert.equal(status.taskAuthorized, true);
  assert.equal(status.taskScope, 'base:record:retrieve');
  assert.equal(f.calls.length, 0);
  const first = await f.action('alice', 'tasks', { view: 'other', fields: ['私用字段'], table: 'other' });
  assert.deepEqual(f.calls[0], { query: { page_size: 30 },
    body: { view_id: 'vew123', field_names: ['标题', '负责人', '截止时间', '状态'], automatic_fields: false },
    token: 'fake-user-alice' });
  const { selection, ...task } = first.rows[0];
  assert.deepEqual(task, { id: 'recA', title: '验收任务', owner: '玩家甲、玩家乙', deadline: new Date(due).toISOString(),
    status: '进行中', sourceUrl: tableUrl + '&record=recA' });
  assert.doesNotMatch(JSON.stringify(first), /private@example|不能共享|unrelated|page:2/);
  assert.deepEqual(await f.client.readTask('alice', selection, check), task);
  const second = await f.action('alice', 'tasks', { next: first.next });
  assert.equal(second.next, null); assert.equal(second.rows[0].id, 'recB');
  assert.equal(second.rows[0].deadline, ''); assert.equal(second.rows[0].owner, '');
  assert.equal(f.calls.at(-1).query.page_token, 'page:2');
  assert.equal((await f.client.readTask('alice', second.rows[0].selection, check)).id, 'recB');
  await assert.rejects(f.action('alice', 'tasks', { next: selection }), { status: 400 });
  await assert.rejects(f.client.readTask('alice', first.next, check), { status: 400 });
  await f.authorize('bob', true);
  await assert.rejects(f.action('bob', 'tasks', { next: first.next }), { status: 400 });
  await assert.rejects(f.client.readTask('bob', selection, check), { status: 400 });
  const changed = createFeishu({ ...f, env: { ...f.env, FEISHU_TASK_TABLE_URL: tableUrl.replace('vew123','vew456') } });
  await assert.rejects(changed.readTask('alice', selection, check), { status: 400 });
  f.pages.set('', { has_more: false, items: [] });
  await assert.rejects(f.client.readTask('alice', selection, check), { status: 409 });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM feishu_documents').get().n, 0);
});

test('刷新时核对源记录、授权代次和页码，在途撤权后丢弃返回的任务', async t => {
  const f = fixture(t);
  await f.authorize('alice', true);
  const { rows } = await f.action('alice', 'tasks');
  f.pages.set('', { has_more: false, items: [{ record_id: 'recA', fields: { ...fields, 状态: '已完成' } }] });
  assert.equal((await f.client.readTask('alice', rows[0].selection, check)).status, '已完成');
  f.pages.set('', { has_more: true, items: [], page_token: '' });
  await assert.rejects(f.action('alice','tasks'), { status: 502 });
  f.pages.set('', { has_more: false, items: [] });
  f.onRead(() => f.action('alice','disconnect'));
  await assert.rejects(f.action('alice','tasks'), { status: 409 });
  f.onRead(null);
  await f.authorize('alice', true);
  await assert.rejects(f.client.readTask('alice', rows[0].selection, check), { status: 400 });
});

test('配置错误时保留知识库连接，拒绝含空视图、重复标识或错误来源的清单链接', async t => {
  for (const url of ['', tableUrl.replace('team.feishu.cn','feishu.cn.invalid'), tableUrl + '&view=another',
    tableUrl + '&table=another', tableUrl.replace('vew123',''), tableUrl.replace('https://','http://'),
    tableUrl.replace('/base/','/wiki/'), tableUrl + '&record=recA', tableUrl.replace('&view=', '&view_id=')]) {
    assert.ok(configureTaskTable({ FEISHU_TASK_TABLE_URL: url }).setup);
  }
  assert.ok(configureTaskTable({ FEISHU_TASK_TABLE_URL: tableUrl, FEISHU_TASK_OWNER_FIELD: '状态' }).setup);
  assert.equal(configureTaskTable({ FEISHU_TASK_TABLE_URL: tableUrl.split('&view=')[0] }).setup, '');
  const f = fixture(t);
  const unavailable = createFeishu({ ...f, env: { ...f.env, FEISHU_TASK_TABLE_URL: '' } });
  const action = body => unavailable.action({ owner: 'alice', action: 'start', body, session: 'alice', check });
  await assert.rejects(action({includeTasks:true}), { status: 503 });
  assert.ok((await action({})).authorizationUrl);
});
