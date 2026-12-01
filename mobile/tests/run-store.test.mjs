import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createRunDistance } from '../../shared/run-distance.js';
import * as store from '../run-store.mjs';

const at = Date.parse('2026-04-07T08:00:00Z');
const sample = (ms, lon, accuracy = 5) => ({
  timestamp: at + ms,
  coords: { latitude: 30, longitude: lon, accuracy },
});
function database(file = ':memory:') {
  const db = new DatabaseSync(file);
  return Object.assign(
    store.initialize({
      execSync: (sql) => db.exec(sql),
      runSync: (s, ...p) => db.prepare(s).run(...p),
      getFirstSync: (s, ...p) => db.prepare(s).get(...p) ?? null,
      getAllSync: (s, ...p) =>
        db
          .prepare(s)
          .all(...p)
          .map((row) => ({ ...row })),
    }),
    { close: () => db.close() },
  );
}
function start(d, owner = 'a', id = 'r1') {
  store.bind(d, owner, at);
  return store.change(d, owner, 'start', at, { id, timezone: 'Asia/Shanghai' });
}

test('跑步采点后暂停，重新打开离线库继续；完成清单可重试，确认后才清理本机', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'player-native-run-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'runs.sqlite');
  let d = database(file);
  start(d);
  store.appendPoints(d, [sample(0, 120), sample(5000, 120.0003), sample(5000, 119)], at + 5000);
  store.change(d, 'a', 'pause', at + 10000);
  store.appendPoints(d, [sample(15000, 130)], at + 16000);
  d.close();
  d = database(file);
  assert.equal(store.offlineOwner(d), 'a');
  assert.equal(store.status(d, 'a', at + 20000).active.activeSeconds, 10);
  store.change(d, 'a', 'resume', at + 20000);
  store.appendPoints(
    d,
    [sample(10000, 179), sample(21000, 121), sample(26000, 121.0003)],
    at + 27000,
  );
  store.change(d, 'a', 'finish', at + 30000);
  const manifest = store.pending(d, 'a').runs[0];
  assert.deepEqual(manifest, {
    id: 'r1',
    endedAt: at + 30000,
    timezone: 'Asia/Shanghai',
    chunkCount: 1,
    pointCount: 4,
    segments: [
      { start: at, end: at + 10000 },
      { start: at + 20000, end: at + 30000 },
    ],
  });
  const { points } = store.chunk(d, 'a', 'r1', 0);
  assert.equal(points.length, 4);
  const track = createRunDistance(manifest.segments);
  points.forEach((p) => track.add(p));
  assert.equal(
    track.distanceMeters,
    Math.round(d.getFirstSync("select distance from runs where id='r1'").distance),
  );
  assert.ok(track.distanceMeters >= 55 && track.distanceMeters <= 62, '停表时跨地点移动不能计里程');
  d.close();
  d = database(file);
  assert.deepEqual(store.pending(d, 'a').runs, [manifest]);
  assert.deepEqual(store.chunk(d, 'a', 'r1', 0).points, points);
  store.ack(d, 'b', 'r1');
  assert.throws(() => store.chunk(d, 'b', 'r1', 0));
  store.ack(d, 'a', 'r1');
  store.ack(d, 'a', 'r1');
  assert.deepEqual(store.pending(d, 'a'), { runs: [] });
  assert.equal(d.getFirstSync('select count(*) n from points').n, 0);
  d.close();
});

test('退出或切换账号时暂停旧账号，断网不能串号；重复点击开始复用同场', () => {
  const d = database();
  start(d);
  assert.equal(store.change(d, 'a', 'start', at + 500, { id: 'another', timezone: 'UTC' }), 'r1');
  store.bind(d, 'b', at + 10000);
  assert.equal(store.status(d, 'a', at + 15000).active.status, 'paused');
  assert.equal(store.status(d, 'b', at + 15000).active, null);
  assert.throws(() => store.change(d, 'a', 'resume', at + 15000));
  store.change(d, 'b', 'start', at + 20000, { id: 'r2', timezone: 'UTC' });
  store.bind(d, null, at + 21000);
  assert.equal(store.offlineOwner(d), null);
  assert.equal(store.status(d, 'b', at + 30000).active.activeSeconds, 1);
  d.close();
});

test('探测到采集服务中断时，按最后一个可靠时间暂停并保留原记录', () => {
  const d = database();
  start(d);
  store.appendPoints(d, [sample(1000, 120)], at + 2000);
  store.interrupted(d, 'a');
  assert.equal(store.status(d, 'a', at + 86400000).active.activeSeconds, 1);
  store.change(d, 'a', 'finish', at + 2 * 86400000);
  assert.equal(store.pending(d, 'a').runs[0].segments[0].end, at + 1000);
  d.close();
});

test('跨块读取顺序固定，重复定位忽略，精度差和隧道不会补画直线', () => {
  const d = database();
  start(d);
  const fixes = Array.from({ length: 1012 }, (_, i) => sample(i * 2000, 120 + i / 200000));
  fixes.push(sample(2030000, 121, 90), sample(2031000, 123), sample(2231000, 134));
  store.appendPoints(d, fixes, at + 2300000);
  const before = store.status(d, 'a', at + 2300000).active;
  store.change(d, 'a', 'finish', at + 2300000);
  const manifest = store.pending(d, 'a').runs[0];
  const chunks = [0, 1].map((i) => store.chunk(d, 'a', 'r1', i).points);
  assert.deepEqual(
    chunks.map((c) => c.length),
    [1000, 15],
  );
  const track = createRunDistance(manifest.segments);
  chunks.flat().forEach((p) => track.add(p));
  assert.equal(track.distanceMeters, before.distanceMeters);
  assert.ok(before.distanceMeters < 550 && before.distanceMeters > 450);
  d.close();
});

test('明确撤权时只保留到最后有效点，弱信号本身继续计时，恢复由本人发起', () => {
  const d = database();
  start(d);
  store.appendPoints(
    d,
    [sample(1000, 120), sample(5000, 120.0004), sample(9000, 121, 400)],
    at + 10000,
  );
  assert.equal(store.status(d, 'a', at + 12000).active.status, 'running');
  assert.equal(store.status(d, 'a', at + 12000).active.pointCount, 3);
  store.interrupted(d, 'a', '系统定位已关闭');
  let state = store.status(d, 'a', at + 80000);
  assert.equal(state.locationNotice, '系统定位已关闭');
  assert.equal(state.active.activeSeconds, 5);
  assert.equal(state.active.pointCount, 2);
  store.change(d, 'a', 'resume', at + 90000);
  state = store.status(d, 'a', at + 92000);
  assert.equal(state.locationNotice, '');
  store.appendPoints(d, [sample(91000, 122)], at + 92000);
  store.change(d, 'a', 'finish', at + 93000);
  assert.deepEqual(
    store.chunk(d, 'a', 'r1', 0).points.map((p) => p[0] - at),
    [1000, 5000, 91000],
  );
  assert.equal(store.pending(d, 'a').runs[0].segments[0].end, at + 5000);
  d.close();
});

test('iOS 进程令牌识别过夜重启，同进程锁屏保持连续，新前台按最后可靠点闭合', () => {
  const d = database();
  store.bind(d, 'a', at);
  store.change(d, 'a', 'start', at, { id: 'r1', timezone: 'UTC', processId: 'app-1' });
  store.appendPoints(d, [sample(1000, 120), sample(6000, 120.0003)], at + 6000, 'app-1');
  assert.equal(store.needsForegroundRecovery(d, 'a', 'app-1'), false);
  assert.equal(store.needsForegroundRecovery(d, 'a', 'app-2'), true);
  store.interrupted(d, 'a', '应用已重启');
  assert.equal(store.status(d, 'a', at + 86400000).active.activeSeconds, 6);
  store.change(d, 'a', 'resume', at + 86400000, { processId: 'app-2' });
  assert.equal(store.needsForegroundRecovery(d, 'a', 'app-2'), false);
  d.close();
});

test('iOS 在新进程先收到真实后台点时保留新的段，不计入失联空档', () => {
  const d = database();
  store.bind(d, 'a', at);
  const hour = 3600000;
  store.change(d, 'a', 'start', at, { id: 'r1', timezone: 'UTC', processId: 'first' });
  store.appendPoints(d, [sample(1000, 120), sample(5000, 120.0002)], at + 6000, 'first');
  store.appendPoints(
    d,
    [sample(hour, 121), sample(hour + 4000, 121.0002)],
    at + hour + 5000,
    'second',
  );
  assert.equal(store.status(d, 'a', at + hour + 5000).active.status, 'running');
  assert.equal(store.needsForegroundRecovery(d, 'a', 'second'), true);
  store.interrupted(d, 'a', '应用已恢复');
  store.change(d, 'a', 'finish', at + hour + 20000);
  const manifest = store.pending(d, 'a').runs[0];
  assert.deepEqual(manifest.segments, [
    { start: at, end: at + 5000 },
    { start: at + hour, end: at + hour + 4000 },
  ]);
  const track = createRunDistance(manifest.segments);
  store.chunk(d, 'a', 'r1', 0).points.forEach((p) => track.add(p));
  assert.equal(
    track.distanceMeters,
    Math.round(d.getFirstSync("select distance from runs where id='r1'").distance),
  );
  assert.equal(manifest.pointCount, 4);
  d.close();
});
