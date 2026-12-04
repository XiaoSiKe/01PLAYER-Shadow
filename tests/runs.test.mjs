import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openStore, ensurePlayer, command } from '../server/db.mjs';
import {
  uploadRunChunk,
  prepareRunFinish,
  finishRun,
  listRuns,
  runSplits,
  runRoute,
} from '../server/runs.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { analyze, citation } from '../server/ai.mjs';

const start = Date.parse('2026-11-22T15:59:00Z');
const options = { stamp: start + 180000, zone: 'Asia/Shanghai', summary: true };
function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const runner = (owner) => ({
    put(body) {
      return uploadRunChunk(db, owner, body, () => ensurePlayer(db, owner));
    },
    async end(body, key = randomUUID()) {
      const prepared = await prepareRunFinish(db, owner, body);
      return command(db, owner, key, { route: 'runs/finish', body }, () => {
        ensurePlayer(db, owner);
        return finishRun(db, owner, prepared);
      });
    },
  });
  return { db, runner };
}
function sample(runId = randomUUID()) {
  return {
    manifest: {
      runId,
      timezone: 'Asia/Shanghai',
      endedAt: start + 160000,
      segments: [
        { start, end: start + 30000 },
        { start: start + 90000, end: start + 120000 },
      ],
      pointCount: 4,
      chunkCount: 2,
    },
    first: {
      runId,
      index: 0,
      points: [
        [start, 0, 10, 4],
        [start + 30000, 0, 10.001, 4],
      ],
    },
    second: {
      runId,
      index: 1,
      points: [
        [start + 90000, 20, 70, 4],
        [start + 120000, 20.001, 70, 4],
      ],
    },
  };
}
const status = (code) => (e) => e.status === code;

test('断网分块、丢失回执和跨暂停的跑步只计一次，跑步记录、周报与时间线共用活动', async (t) => {
  const { db, runner } = setup(t),
    me = runner('me'),
    other = runner('other');
  const { manifest, first, second } = sample();
  me.put(second);
  await assert.rejects(() => me.end(manifest), status(409));
  assert.equal(db.prepare('SELECT count(*) AS n FROM activities').get().n, 0);
  me.put(first);
  me.put(first);
  assert.throws(() => me.put({ ...first, points: [first.points[0]] }), status(409));
  const result = await me.end(manifest, 'finish-before-disconnect');
  assert.equal((await me.end(manifest, 'finish-before-disconnect')).id, result.id);
  assert.deepEqual(await me.end(manifest), { id: result.id, created: 0 });
  await assert.rejects(() => me.end({ ...manifest, endedAt: manifest.endedAt + 100 }), status(409));
  assert.deepEqual(me.put(first), { ok: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM activities').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM trip_entries').get().n, 0);
  const snapshot = healthView(db, 'me', options);
  assert.equal(snapshot.records[0].id, result.id);
  assert.equal(snapshot.records[0].localDate, '2026-11-22');
  assert.deepEqual(snapshot.weekly.running, { count: 1, distanceMeters: 222, activeSeconds: 60 });
  assert.equal(snapshot.weekly.durationMinutes, 1);
  assert.equal(snapshot.candidates.length, 0);
  const [row] = listRuns(db, 'me').records;
  assert.deepEqual(row, {
    id: result.id,
    runId: manifest.runId,
    title: '跑步',
    distanceMeters: 222,
    activeSeconds: 60,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(manifest.endedAt).toISOString(),
    pointCount: 4,
  });
  assert.ok(!JSON.stringify(snapshot).includes('10.001'));
  assert.equal(citation(db, 'me', 'activity:' + result.id).category, 'health');
  assert.ok(!JSON.stringify(citation(db, 'me', 'activity:' + result.id)).includes('10.001'));
  assert.deepEqual(runRoute(db, 'me', { id: result.id }), {
    points: first.points,
    segments: manifest.segments,
    nextCursor: '1',
  });
  assert.deepEqual(runRoute(db, 'me', { id: result.id, cursor: '1' }), {
    points: second.points,
    segments: [],
    nextCursor: null,
  });
  assert.throws(() => runRoute(db, 'other', { id: result.id }), status(404));
  assert.deepEqual(listRuns(db, 'other').records, []);
  await assert.rejects(() => other.end(manifest), status(409));
  other.put(first);
  other.put(second);
  assert.notEqual((await other.end(manifest)).id, result.id);

  // A precise training interval overlaps the two running periods by 10 seconds each.
  healthAction(db, 'me', 'log', {
    kind: 'workout',
    title: '同时记录的体能',
    timezone: options.zone,
    startedAt: new Date(start + 20000).toISOString(),
    endedAt: new Date(start + 100000).toISOString(),
  });
  assert.equal(healthView(db, 'me', options).weekly.durationMinutes, 2);
  const report = await analyze(db, null, 'me', {
    kind: 'week', from: '2026-11-22', to: '2026-11-23', categories: ['health'],
  });
  assert.equal(report.coverage.minutes, 2);
  assert.equal(report.coverage.runMeters, 222);
  assert.equal(report.coverage.runs, 1);
  assert.equal(report.citations.find(row => row.id === 'activity:' + result.id).distanceMeters, 222);
  assert.ok(!JSON.stringify(report).includes('10.001'));
  assert.equal(healthView(db, 'me', options).candidates.length, 0);
  assert.throws(
    () => healthAction(db, 'me', 'update', { id: result.id, version: 1, durationMinutes: 99 }),
    status(409),
  );
  healthAction(db, 'me', 'update', { id: result.id, version: 1, title: '傍晚慢跑' });
  assert.equal(listRuns(db, 'me').records[0].title, '傍晚慢跑');
  const del = healthAction(db, 'me', 'delete', { id: result.id, version: 2 });
  assert.throws(() => runRoute(db, 'me', { id: result.id }), status(404));
  assert.equal(listRuns(db, 'me').records.length, 0);
  assert.equal(healthView(db, 'me', options).weekly.running.count, 0);
  const restored = healthAction(db, 'me', 'restore', { id: result.id, version: del.version });
  assert.equal(runRoute(db, 'me', { id: result.id }).points.length, 2);
  const removed = healthAction(db, 'me', 'delete', { id: result.id, version: restored.version });
  healthAction(db, 'me', 'purge', { id: result.id, version: removed.version });
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM run_track_chunks WHERE owner_id=?').get('me').n,
    0,
  );
  assert.throws(() => me.put(first), status(410));
  await assert.rejects(() => me.end(manifest), status(410));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('GPS 信号丢失、跳点、重复页与无定位的计时记录', async (t) => {
  const { db, runner } = setup(t),
    me = runner('runner');
  const base = {
    timezone: 'UTC',
    endedAt: start + 200000,
    segments: [{ start, end: start + 200000 }],
  };
  const runId = randomUUID();
  const points = [
    [start, 0, 0, 5],
    [start + 1000, 0, 0.000001, 5],
    [start + 2000, 0, 90, 5],
    [start + 10000, 0, 0.001, 5],
    [start + 15000, 0, 10, 90],
    [start + 30000, 0, 20, 3],
    [start + 199000, 0, 30, 3],
  ];
  assert.throws(() => me.put({ runId, index: 0, points: [[start, 30, 40, -1]] }), status(400));
  me.put({ runId, index: 0, points });
  await me.end({ ...base, runId, pointCount: points.length, chunkCount: 1 });
  const first = listRuns(db, 'runner').records[0];
  assert.equal(first.distanceMeters, 111);
  const empty = await me.end({ ...base, runId: randomUUID(), pointCount: 0, chunkCount: 0 });
  const page = listRuns(db, 'runner', { limit: 1 });
  const next = listRuns(db, 'runner', { limit: 1, cursor: page.nextCursor });
  assert.notEqual(page.records[0].id, next.records[0].id);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(runRoute(db, 'runner', { id: empty.id }), {
    points: [],
    segments: base.segments,
    nextCursor: null,
  });
  assert.throws(() => runRoute(db, 'runner', { id: empty.id, cursor: 1 }), status(400));
  const invalid = sample();
  me.put(invalid.first);
  await assert.rejects(
    () =>
      me.end({
        ...invalid.manifest,
        segments: [{ start, end: start + 5000 }],
        chunkCount: 1,
        pointCount: 2,
      }),
    status(400),
  );
  await assert.rejects(
    () => me.end({ ...base, segments: [], pointCount: 0, chunkCount: 0, runId: randomUUID() }),
    status(400),
  );
  assert.equal(listRuns(db, 'runner').records.length, 2);
});

test('多块计距让出数据库与事件循环，取消或并行完成不留下半场记录', async (t) => {
  const { db, runner } = setup(t),
    me = runner('runner');
  const runId = randomUUID(),
    count = 20;
  const plan = {
    runId,
    timezone: 'UTC',
    endedAt: start + count * 1000,
    segments: [{ start, end: start + count * 1000 }],
    chunkCount: count,
    pointCount: count,
  };
  for (let index = 0; index < count; index++)
    me.put({ runId, index, points: [[start + index * 1000, 15, 50 + index * 0.00002, 3]] });

  const abort = new AbortController();
  const interrupted = prepareRunFinish(db, 'runner', plan, abort.signal);
  assert.equal(db.isTransaction, false);
  abort.abort();
  await assert.rejects(interrupted, { name: 'AbortError' });
  assert.equal(listRuns(db, 'runner').records.length, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM run_upload_chunks').get().n, count);

  const first = me.end(plan),
    simultaneous = me.end(plan);
  const ordinary = await new Promise((resolve, reject) =>
    setImmediate(() => {
      try {
        assert.equal(db.isTransaction, false);
        assert.equal(listRuns(db, 'runner').records.length, 0);
        ensurePlayer(db, 'other');
        resolve(healthAction(db, 'other', 'log', { kind: 'water', title: '喝水' }));
      } catch (error) {
        reject(error);
      }
    }),
  );
  assert.equal(ordinary.title, '喝水');
  const completed = await Promise.all([first, simultaneous]);
  assert.equal(completed[0].id, completed[1].id);
  assert.equal(completed[0].created + completed[1].created, 1);

  // A new, different chunk staged after preparation must prevent publishing this snapshot.
  const changedId = randomUUID();
  const emptyPlan = { ...plan, runId: changedId, chunkCount: 0, pointCount: 0 };
  const measured = await prepareRunFinish(db, 'runner', emptyPlan);
  me.put({ runId: changedId, index: 0, points: [[start, 15, 50, 3]] });
  assert.throws(
    () => command(db, 'runner', 'interleaved', emptyPlan, () => finishRun(db, 'runner', measured)),
    status(409),
  );
  assert.equal(listRuns(db, 'runner').records.length, 1);
});


test('公里边界跨分块插值，去除暂停，末段用时和距离加总等于全程', async t => {
  const { db, runner } = setup(t);
  const me = runner('me'), runId = randomUUID();
  const a = { start, end: start + 120000 };
  const b = { start: start + 3600000, end: start + 3720000 };
  for (const [index, points] of [
    [[a.start, 0, 0, 3], [a.end, 0, .006, 3]],
    [[b.start, 30, 0, 3], [b.end, 30.006, 0, 3]],
  ].entries()) me.put({ runId, index, points });
  const { id } = await me.end({ runId, timezone: 'UTC', segments: [a,b], endedAt: b.end, pointCount: 4, chunkCount: 2, targetMeters: 3000 });
  const { splits } = await runSplits(db, 'me', id);
  const [run] = listRuns(db, 'me').records;
  assert.equal(run.targetMeters, 3000);
  assert.equal(splits.length, 2);
  assert.equal(splits[0].meters, 1000);
  assert.ok(Math.abs(splits[0].seconds - 180) < 1);
  assert.equal(splits[0].meters + splits[1].meters, run.distanceMeters);
  assert.equal(splits[0].seconds + splits[1].seconds, run.activeSeconds);
  await assert.rejects(() => runSplits(db, 'other', id), status(404));
});
