import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ensurePlayer, openStore, problem } from '../server/db.mjs';
import { createWecom } from '../server/wecom.mjs';

const env = {
  WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=synthetic-fixture',
  WECOM_GROUP_NAME: '协同验收群', WECOM_SENDER_IDS: 'player-a, player-b',
};
const check = () => {};
const owner = 'player-a', selection = 'test-selection-a';
const record = {
  id: 'rec1', title: '例会\n<@all>', owner: '一号', deadline: '2026-12-03T04:00:00.000Z', status: '进行中',
  sourceUrl: 'https://example.feishu.cn/base/baseToken?table=tbl1&record=rec1',
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-wecom-'));
  const path = join(dir, 'private.sqlite');
  const key = randomBytes(32);
  let db = openStore(path);
  for (const id of [owner,'player-b','other']) ensurePlayer(db, id);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const control = { remote: () => Response.json({ errcode: 0 }), record: { ...record }, reads: 0, posts: [] };
  function build(options) {
    return createWecom({ db, key, env, demo: false,
      async readTask(id, token, verify) {
        verify();
        if (token !== 'test-selection-' + id.slice(-1)) problem(403, '选取无效');
        control.reads++;
        return control.record;
      },
      async fetchWebhook(url, options) {
        assert.equal(url, env.WECOM_WEBHOOK_URL); assert.equal(options.method, 'POST');
        assert.equal(options.redirect, 'error'); assert.ok(options.signal);
        control.posts.push(JSON.parse(options.body)); return control.remote();
      }, ...options,
    });
  }
  return { control, build, restart() { db.close(); db = openStore(path); return build(); } };
}

test('发往配置群的内容来自有读取权限的飞书记录，跨玩家、消息替换、陈旧预览均不能发送', async t => {
  const { control, build } = fixture(t);
  const api = build();
  assert.equal(api.status('other').destination, '');
  assert.equal(build({ demo: true }).status(owner).ready, false);
  const bad = build({ env: { ...env, WECOM_WEBHOOK_URL: 'https://example.test/redirect?key=synthetic' } });
  assert.equal(bad.status(owner).ready, false);
  await assert.rejects(bad.preview(owner, {selection}, check), {status:503});
  await assert.rejects(api.preview('other', {selection}, check), {status:403});
  assert.equal(control.reads, 0);
  await assert.rejects(api.preview(owner, {selection,content:'外部提供的消息'}, check), {status:400});
  const preview = await api.preview(owner, {selection}, check);
  assert.equal(preview.state, 'ready'); assert.equal(preview.destination, env.WECOM_GROUP_NAME);
  assert.ok(!preview.content.includes('<@all>')); assert.ok(preview.content.includes('例会 ＜＠all＞'));
  assert.ok(preview.content.includes('2026-12-03 12:00（北京时间）'));
  assert.ok(preview.content.endsWith(record.sourceUrl));
  assert.ok(!JSON.stringify(preview).includes('key='));
  assert.deepEqual(control.posts, []);
  const body = {selection,confirmation:preview.confirmation};
  await assert.rejects(api.send(owner, {...body, mention:'@all'}, 'a', check), {status:400});
  await assert.rejects(api.send('player-b', {...body, selection:'test-selection-b'}, 'b', check), {status:409});
  await assert.rejects(api.send(owner, {...body, selection:'wrong-token'}, 'c', check), {status:409});
  control.record.status = '已完成';
  await assert.rejects(api.send(owner, body, 'd', check), {status:409});
  assert.deepEqual(control.posts, []);
  const changed = await api.preview(owner, {selection}, check);
  assert.deepEqual(await api.send(owner, {selection,confirmation:changed.confirmation}, 'e', check), {state:'sent', replayed:false});
  assert.deepEqual(control.posts,[{msgtype:'text',text:{content:changed.content}}]);
  assert.equal((await api.preview(owner, {selection}, check)).state, 'sent');
  await assert.rejects(api.send(owner, body, 'e', check), {status:409});
});

test('重复确认、并发确认和重启后重放都只投递一次；响应遗失保留待核实状态', async t => {
  const { control, build, restart } = fixture(t);
  let api = build();
  const bodyA = {selection, confirmation: (await api.preview(owner,{selection},check)).confirmation};
  const bodyB = {selection, confirmation: (await api.preview(owner,{selection},check)).confirmation};
  const started = Promise.withResolvers(), reply = Promise.withResolvers();
  control.remote = () => { started.resolve(); return reply.promise; };
  const first = api.send(owner, bodyA, 'first', check);
  await started.promise;
  for (const [body, key] of [[bodyA,'first'],[bodyA,'again'],[bodyB,'another-preview']])
    assert.deepEqual(await api.send(owner,body,key,check), {state:'unknown',replayed:true});
  const otherSelection = 'test-selection-b';
  const pending = await api.preview('player-b',{selection:otherSelection},check);
  assert.equal(pending.state,'unknown'); assert.equal(pending.repeat,'');
  reply.reject(Error('connection closed'));
  assert.deepEqual(await first,{state:'unknown',replayed:false});
  api = restart();
  assert.deepEqual(await api.send(owner,bodyA,'first',check),{state:'unknown',replayed:true});
  assert.equal((await api.preview(owner, {selection}, check)).state, 'unknown');
  assert.equal(control.posts.length,1);
  const uncertain = await api.preview(owner,{selection},check);
  assert.ok(uncertain.repeat); assert.equal(uncertain.confirmation,'');
  await assert.rejects(api.send(owner,{selection,confirmation:uncertain.repeat},'wrong-kind',check),{status:409});
  const next = await api.preview(owner,{selection,repeat:uncertain.repeat},check);
  const concurrent = await api.preview(owner,{selection,repeat:uncertain.repeat},check);
  assert.equal(next.state,'ready'); assert.equal(control.posts.length,1);
  control.remote = () => Response.json({errcode:0});
  await api.send(owner,{selection,confirmation:next.confirmation},'new-after-check',check);
  assert.deepEqual(await api.send(owner,{selection,confirmation:concurrent.confirmation},'second-after-check',check),
    {state:'sent',replayed:true});
  assert.equal(control.posts.length,2);
  await assert.rejects(api.preview(owner,{selection,repeat:uncertain.repeat},check),{status:409});
  const sent = await api.preview(owner,{selection},check);
  assert.equal(sent.state,'sent'); assert.ok(sent.repeat);
  const again = await api.preview(owner,{selection,repeat:sent.repeat},check);
  assert.deepEqual(await api.send(owner,{selection,confirmation:again.confirmation},'user-wants-another',check),
    {state:'sent',replayed:false});
  assert.equal(control.posts.length,3);
});

test('企微明确拒绝后可重新预览重试，重放被拒的确认不会发第二条', async t => {
  const { control, build } = fixture(t);
  const api = build();
  control.remote = () => Response.json({errcode:45009, errmsg:'limited'});
  const body = {selection, confirmation: (await api.preview(owner,{selection},check)).confirmation};
  assert.deepEqual(await api.send(owner,body,'reject',check),{state:'rejected',replayed:false});
  assert.deepEqual(await api.send(owner,body,'reject-with-new-key',check),{state:'rejected',replayed:true});
  control.remote = () => Response.json({errcode:0});
  const retry = await api.preview(owner,{selection},check);
  assert.equal(retry.state,'ready');
  assert.deepEqual(await api.send(owner,{selection,confirmation:retry.confirmation},'new-attempt',check),{state:'sent',replayed:false});
  assert.equal(control.posts.length,2);
});

test('非成功 HTTP、空回复和缺少企微错误码都视为结果待核实', async t => {
  const { control, build } = fixture(t);
  const api = build();
  for (const [i,response] of [Response.json({errcode:0},{status:502}), new Response(''), Response.json({})].entries()) {
    control.record.title = '测试任务 ' + i;
    control.remote = () => response;
    const { confirmation } = await api.preview(owner, {selection}, check);
    assert.equal((await api.send(owner,{selection,confirmation},'send-'+i,check)).state, 'unknown');
  }
});
