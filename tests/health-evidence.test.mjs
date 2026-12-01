import assert from 'node:assert/strict';
import test from 'node:test';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { healthEvidence } from '../server/health-evidence.mjs';

function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a', 'b']) ensurePlayer(db, owner, { timezone: 'UTC' });
  const write = (action, body) => healthAction(db, 'a', action, body);
  const log = (kind, at, details) =>
    write('log', {
      kind,
      title: kind,
      ...(at.includes('T') ? { startedAt: at } : { localDate: at }),
      details,
    });
  const evidence = (args = {}) => healthEvidence(db, 'a', { metric: 'energy', ...args });
  return { db, write, log, evidence };
}

test('同一秒的自评按实际毫秒取最新值，补录较早的自评不覆盖它', (t) => {
  const { db, log, evidence } = setup(t);
  const latest = log('health', '2026-06-01T12:00:00.300Z', { energy: 41 });
  const earlier = log('health', '2026-06-01T12:00:00.200Z', { energy: 40 });
  db.prepare('UPDATE activities SET created_at=? WHERE id=?').run('2026-06-02T00:00:00.000Z', latest.id);
  db.prepare('UPDATE activities SET created_at=? WHERE id=?').run('2026-06-03T00:00:00.000Z', earlier.id);
  assert.equal(evidence().baseline.activityId, latest.id);
  assert.equal(evidence().value, 41);
});

test('依据按实际逐笔封顶计值、最近在前翻页，支持日期精度与真零', (t) => {
  const { db, log, evidence } = setup(t);
  assert.deepEqual(evidence(), {
    metric: 'energy',
    value: null,
    at: null,
    source: null,
    reason: null,
    activityId: null,
    baseline: null,
    changes: [],
    nextCursor: null,
    totalChanges: 0,
  });
  const base = log('health', '2026-06-01T00:00:00Z', { energy: 96 });
  const events = [
    log('rest', '2026-06-02', { energyGain: 40 }),
    log('rest', '2026-06-03', { energyGain: 10 }),
    log('workout', '2026-06-04T12:00:00Z', { energyCost: 60 }),
    log('rest', '2026-06-05', { energyGain: 20 }),
    log('workout', '2026-06-06', { energyCost: 100 }),
  ];
  const first = evidence({ limit: 2 });
  assert.equal(first.value, 0);
  assert.deepEqual(first.baseline, {
    activityId: base.id,
    value: 96,
    at: base.startedAt,
    source: 'self',
  });
  assert.equal(first.totalChanges, 5);
  assert.deepEqual(
    first.changes.map((x) => x.activityId),
    [events[4].id, events[3].id],
  );
  const middle = evidence({ limit: 2, cursor: first.nextCursor });
  const last = evidence({ limit: 2, cursor: middle.nextCursor });
  assert.equal(last.nextCursor, null);
  const all = [...first.changes, ...middle.changes, ...last.changes];
  assert.deepEqual(
    all.map((x) => x.delta),
    [-60, 20, -60, 0, 4],
  );
  assert.deepEqual(
    all.map((x) => x.at),
    ['2026-06-06', '2026-06-05', events[2].startedAt, '2026-06-03', '2026-06-02'],
  );
  assert.ok(all.every((x) => x.source === 'rule' && x.reason));
  const legacy = healthView(db, 'a').states[0];
  assert.deepEqual(
    legacy.changes,
    all.toReversed().map(({ activityId, delta, reason }) => ({ activityId, delta, reason })),
  );
  assert.deepEqual(healthView(db, 'a', { summary: true }).states, [
    { metric: 'energy', value: 0, source: 'rule', at: '2026-06-06' },
  ]);
});

test('本人更正、删除和新自评会使旧依据页过期；他人和不相关记录不影响读取', (t) => {
  const { db, write, log, evidence } = setup(t);
  log('health', '2026-05-01', { energy: 50 });
  const one = log('rest', '2026-05-02', { energyGain: 5 });
  const two = log('workout', '2026-05-03', { energyCost: 5 });
  log('rest', '2026-05-04', { energyGain: 5 });
  const cursor = () => evidence({ limit: 1 }).nextCursor;
  const read = (pos) => evidence({ cursor: pos, limit: 1 });
  const expired = (pos) =>
    assert.throws(
      () => read(pos),
      (e) => e.status === 409,
    );
  const first = cursor();
  healthAction(db, 'b', 'log', { kind: 'health', title: '他人', details: { energy: 100 } });
  log('journal', '2026-05-05', {});
  assert.equal(read(first).changes[0].activityId, two.id);
  assert.throws(
    () => healthEvidence(db, 'b', { metric: 'energy', cursor: first }),
    (e) => e.status === 409,
  );
  write('update', { id: one.id, version: one.version, title: '更正后的休息' });
  expired(first);
  const second = cursor();
  write('delete', { id: two.id, version: two.version });
  expired(second);
  const third = cursor();
  log('health', '2026-05-06', { energy: 0 });
  expired(third);
  const fresh = evidence();
  assert.equal(fresh.source, 'self');
  assert.equal(fresh.value, 0);
  assert.equal(fresh.totalChanges, 0);
  assert.deepEqual(fresh.changes, []);
  assert.equal(fresh.nextCursor, null);
});
