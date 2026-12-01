import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createSuite } from '../server/api.mjs';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), '01player-decisions-api-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir } });
  const server = http.createServer((req, res) =>
    suite.handle(req, res, () => {
      res.writeHead(404);
      res.end();
    }),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    try {
      await new Promise((resolve) => server.close(resolve));
    } finally {
      suite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  function client() {
    let cookie = '';
    return async (path, body, { status = 200, key = randomUUID() } = {}) => {
      const url = path === 'community/register' ? '/api/' + path : '/api/player/v1/' + path;
      const response = await fetch(origin + url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'X-Community-Request': '1',
          'X-Player-Request': '1',
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.headers.has('set-cookie'))
        cookie = response.headers.get('set-cookie').split(';')[0];
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data;
    };
  }
  async function register(name) {
    const api = client();
    const { user } = await api('community/register', {
      name,
      email: name + '@fixture.test',
      password: 'testing-only-strong-password',
    });
    await api('profile/save', { timezone: 'UTC', version: 0 });
    return { api, user };
  }
  return { db: suite.db, client, register };
}

test('决定可重试、回看和调整依据；撤回共享、删除来源和清除本人决定后同步收窄导出', async (t) => {
  const { db, client, register } = await fixture(t);
  const { api: a, user: alice } = await register('alice');
  const { api: b, user: bob } = await register('bob');
  const privateEntry = await a('health/log', {
    kind: 'journal',
    title: '骑行后的个人手记',
    notes: '周末自己走了一遍',
  });
  const localRef = 'activity:' + privateEntry.id;
  const friend = await a('domains/relationship.request', { playerId: bob.id });
  await b('domains/relationship.respond', { id: friend.id, accept: true });
  const goal = await b('domains/shared.create', {
    playerId: alice.id,
    title: '共同目标仅在共享期间可见',
  });
  await a('domains/shared.respond', { id: goal.id, accept: true });
  const sharedRef = 'shared_items:' + goal.id;

  const save = (body, opts) => a('domains/decision.save', body, opts);
  const { id } = await save({ title: '周末怎么去上课？', options: ['骑行', '乘车'] });
  const current = async () => (await a('state')).domains.decisions.find((d) => d.id === id);
  const url = 'decisions/evidence?id=' + encodeURIComponent(id);
  const draft = await current();
  assert.equal(draft.choice, '');
  assert.equal(draft.nextStep, '');
  assert.equal(draft.activityId, null);
  assert.deepEqual((await a(url)).records, []);
  await client()(url, undefined, { status: 401 });
  await b(url, undefined, { status: 404 });

  const ownSelection = {
    id,
    expectedUpdatedAt: draft.updatedAt,
    choice: '骑行',
    reason: '我自己试过两条路线',
    nextStep: '周五给自行车充气',
    reviewDate: '2026-12-04',
    evidenceIds: [sharedRef, localRef, sharedRef],
  };
  const initial = await save(ownSelection, { key: 'my-selection' });
  const repeat = await save(ownSelection, { key: 'my-selection' });
  assert.equal(initial.id, repeat.id);
  assert.equal(repeat.replayed, true);
  const picked = await current();
  assert.equal(picked.choice, '骑行');
  assert.equal(picked.nextStep, '周五给自行车充气');
  assert.equal(picked.reviewDate, '2026-12-04');
  assert.equal(picked.reason, ownSelection.reason);
  assert.deepEqual(
    (await a(url)).records.map((x) => x.id),
    [sharedRef, localRef],
  );
  assert.deepEqual((await a('export')).records.decision_evidence, [
    { decision_id: id, reference: sharedRef },
    { decision_id: id, reference: localRef },
  ]);
  assert.deepEqual((await b('export')).records.decision_evidence, []);
  await b(
    'domains/decision.save',
    { id, expectedUpdatedAt: picked.updatedAt, result: '别人的决定' },
    { status: 404 },
  );
  await save({ ...ownSelection, choice: '乘车' }, { key: 'my-selection', status: 409 });

  // An older client edits the result without knowing the new fields.
  await save({ id, expectedUpdatedAt: picked.updatedAt, result: '实测花了十九分钟' });
  const reviewed = await current();
  assert.equal(reviewed.activityId, picked.activityId);
  assert.equal(reviewed.nextStep, picked.nextStep);
  assert.equal(reviewed.result, '实测花了十九分钟');
  assert.deepEqual(
    (await a(url)).records.map((x) => x.id),
    [sharedRef, localRef],
  );
  assert.equal((await a('state')).health.records.filter((r) => r.kind === 'decision').length, 1);
  await save(
    { id, expectedUpdatedAt: picked.updatedAt, nextStep: '上一设备的旧表单' },
    { status: 409 },
  );

  await b('domains/shared.revoke', { id: goal.id });
  assert.deepEqual(
    (await a(url)).records.map((x) => x.id),
    [localRef],
  );
  const afterRevoke = await a('export');
  assert.deepEqual(afterRevoke.records.decision_evidence, [
    { decision_id: id, reference: localRef },
  ]);
  assert.ok(!JSON.stringify(afterRevoke).includes(sharedRef));
  assert.ok(!JSON.stringify(afterRevoke).includes('共同目标仅在共享期间可见'));
  await a('health/delete', { id: privateEntry.id, version: privateEntry.version });
  assert.deepEqual((await a(url)).records, []);
  const afterDelete = await a('export');
  assert.deepEqual(afterDelete.records.decision_evidence, []);
  assert.ok(!JSON.stringify(afterDelete).includes(privateEntry.id));
  assert.ok(!JSON.stringify(afterDelete).includes('周末自己走了一遍'));
  assert.equal(afterDelete.records.decisions.find((d) => d.id === id).next_step, picked.nextStep);
  assert.equal((await current()).result, reviewed.result);
  const event = (await a('state')).health.records.find((row) => row.id === reviewed.activityId);
  const trash = await a('health/delete', { id: event.id, version: event.version });
  await a(url, undefined, { status: 404 });
  assert.deepEqual((await a('export')).records.decisions, []);
  await a('health/purge', trash);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM decision_evidence WHERE decision_id=?').get(id).n,
    0,
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('失效、空或不属于本人的依据导致决定、时间线、旧引用和幂等回执一起回滚', async (t) => {
  const { db, register } = await fixture(t);
  const { api: a, user } = await register('a');
  const { api: b } = await register('b');
  const journal = await a('health/log', { kind: 'journal', title: '自己的依据' });
  const other = await b('health/log', { kind: 'journal', title: '另一账号的资料' });
  const local = 'activity:' + journal.id;
  const op = 'domains/decision.save';
  const { id } = await a(op, {
    title: '要先读哪一本',
    choice: '随笔',
    reason: '自己决定',
    nextStep: '翻开第一页',
    evidenceIds: [local],
  });
  const old = (await a('state')).domains.decisions[0];
  const oldTimeline = (await a('state')).health.records.find((row) => row.id === old.activityId);
  const url = 'decisions/evidence?id=' + id;
  for (const [bad, status] of [
    ['activity:' + other.id, 409],
    ['activity:removed', 409],
    ['', 400],
    ['activity:', 400],
    ['decisions:' + id, 400],
    ['activity:' + old.activityId, 400],
  ]) {
    const key = randomUUID();
    await a(
      op,
      {
        id,
        expectedUpdatedAt: old.updatedAt,
        choice: '暂不提交',
        nextStep: '失败的下一步',
        result: '失败的回顾',
        evidenceIds: [local, bad],
      },
      { key, status },
    );
    assert.deepEqual((await a('state')).domains.decisions[0], old);
    assert.deepEqual(
      (await a('state')).health.records.find((row) => row.id === old.activityId),
      oldTimeline,
    );
    assert.deepEqual(
      (await a(url)).records.map((row) => row.id),
      [local],
    );
    assert.equal(
      db
        .prepare('SELECT 1 FROM command_receipts WHERE owner_id=? AND request_key=?')
        .get(user.id, key),
      undefined,
    );
  }
  const failedKey = 'retry-creation-after-fixing-evidence';
  await a(
    op,
    { title: '补充的决定', choice: '我的选择', evidenceIds: ['activity:missing'] },
    { key: failedKey, status: 409 },
  );
  assert.equal((await a('state')).domains.decisions.length, 1);
  assert.equal((await a('state')).health.records.filter((r) => r.kind === 'decision').length, 1);
  const success = await a(
    op,
    { title: '补充的决定', choice: '我的选择', evidenceIds: [local] },
    { key: failedKey },
  );
  assert.notEqual(success.id, id);
  await a(op, { id, expectedUpdatedAt: old.updatedAt, evidenceIds: [] });
  assert.deepEqual((await a(url)).records, []);
  assert.deepEqual((await a('export')).records.decision_evidence, [
    { decision_id: success.id, reference: local },
  ]);
});
