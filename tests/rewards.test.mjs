import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { ensurePlayer, openStore, command } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { healthAction } from '../server/health.mjs';
import {
  achievementView,
  acknowledgeReward,
  rewardMetrics,
  rewardPulse,
} from '../server/rewards.mjs';
import { HIDDEN_EVENTS, REWARD_METRICS, SYSTEM_ACHIEVEMENTS } from '../shared/reward-catalog.js';

const DAY = 86400000;
test('v41 升级静默补齐成就，保留旧解锁时间，新活动仍会正常通知', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-achievement-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'player.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE store_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
    CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL) STRICT;
    INSERT INTO store_meta VALUES('instance_id','local'),('demo','0'); BEGIN;`);
  for (const name of readdirSync(new URL('../server/migrations/', import.meta.url)).filter(name => parseInt(name) <= 41).sort()) {
    legacy.exec(readFileSync(new URL('../server/migrations/' + name, import.meta.url), 'utf8'));
    legacy.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(parseInt(name), name, '2020-01-01');
  }
  legacy.exec('COMMIT');
  ensurePlayer(legacy, 'me');
  domainAction(legacy, 'me', 'journal.add', { title:'保留的随记' });
  legacy.exec("DELETE FROM reward_unlocks; DELETE FROM reward_progress;");
  const first = SYSTEM_ACHIEVEMENTS.find(item => item.metric === 'activeDays' && item.threshold === 1);
  legacy.prepare('INSERT INTO reward_unlocks VALUES(?,?,?,0,NULL)').run('me', first.id, '2020-02-03T00:00:00Z');
  legacy.close();
  const db = openStore(file);
  t.after(() => db.close());
  assert.equal(achievementView(db, 'me').find(item => item.id === first.id).unlockedAt, '2020-02-03T00:00:00Z');
  assert.equal(db.prepare('SELECT count(*) AS n FROM reward_unlocks WHERE notify=1').get().n, 0);
  assert.ok(achievementView(db, 'me').filter(item => item.unlocked).length >= 2);
  assert.equal(rewardPulse(db, 'me', 'quiet', { interactive:false }).notice, null);
  domainAction(db, 'me', 'book.save', { title:'新的阅读' });
  assert.equal(rewardPulse(db, 'me', 'new-book', { interactive:false }).notice.kind, 'achievement');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
const csv = readFileSync(new URL('../examples/hevy-workouts.csv', import.meta.url), 'utf8');
function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['me', 'peer']) ensurePlayer(db, id);
  const act = (name, body, owner = 'me') => domainAction(db, owner, name, body);
  const log = (kind, fields) => healthAction(db, 'me', 'log', { kind, title: kind, ...fields });
  return { db, act, log };
}
test('35 项指标从已确认的跨模块事实计算，关联对象去重', (t) => {
  const { db, act, log } = fixture(t);
  assert.deepEqual(Object.keys(rewardMetrics(db, 'me')).sort(), Object.keys(REWARD_METRICS).sort());
  assert.equal(achievementView(db, 'nobody').length, 98);
  const g = act('goal.save', { title: '写一段曲子' }),
    s = act('skill.save', { title: '和声', goalId: g.id });
  const c = act('course.save', {
    title: '曲式',
    location: '音乐楼',
    startsAt: '2099-05-11T09:00:00Z',
    endsAt: '2099-05-11T10:00:00Z',
  });
  act('reflection.save', { answer: '旋律要能哼出来。' });
  act('day.confirm', { mode: 'plan' });
  act('day.confirm', { mode: 'review' });
  act('decision.save', {
    title: '练法',
    options: ['键盘', '小提琴'],
    choice: '键盘',
    result: '练完了',
  });
  const book = act('book.save', { title: '音阶', status: 'finished' });
  const x = act('excerpt.add', {
    bookId: book.id,
    goalId: g.id,
    quote: '一步一音',
    note: '写下来',
  });
  const p = act('practice.add', {
    title: '试奏',
    skillId: s.id,
    excerptId: x.id,
    courseId: c.id,
    goalId: g.id,
    feedback: 'good',
    evidence: '本次作品说明',
  });
  act('task.save', { title: '练第一节', practiceId: p.id, goalId: g.id });
  act('goal.save', {
    id: g.id,
    status: 'done',
    expectedUpdatedAt: db.prepare('SELECT updated_at FROM goals WHERE id=?').get(g.id).updated_at,
  });
  // Legacy vehicle history still contributes without reopening the retired writer.
  db.prepare("INSERT INTO vehicles(id,owner_id,name,kind,parking,created_at,updated_at) VALUES('v','me','绿车','自行车','','2020','2020')").run();
  act('trip.add', { courseId: c.id, mode: '骑车', outingId: '出行' });
  act('reading.add', { bookId: book.id, outingId: '出行' });
  act('reading.add', { bookId: book.id, localDate: '2002-01-07' });
  act('journal.add', { title: '一段', text: '片段', kind: '随记' });
  log('health', { details: { energy: 0 } });
  log('sleep', {});
  log('workout', {});
  const metrics = rewardMetrics(db, 'me');
  for (const [key, count] of Object.entries(metrics))
    assert.ok(count >= 1, key + ' 应有一项真实依据');
  assert.equal(metrics.rereadBooks, 1);
  assert.equal(metrics.activeDays, 2);
  assert.equal(metrics.activeWeeks, 2);
  assert.equal(metrics.activeMonths, 2);
  assert.equal(metrics.readingDays, 2);
  assert.equal(metrics.goalTasks, 1);
  assert.equal(metrics.fullDays, 1);
  assert.equal(metrics.evidenceReviews, 1);
  assert.equal(metrics.studyRestDays, 1);
  const peer = rewardMetrics(db, 'peer');
  assert.equal(peer.activeDays, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
test('一次批量导入只刷新一次成就；误合并、删除和恢复更正进度，首次解锁和通知不重复', (t) => {
  const { db } = fixture(t);
  db.exec(`CREATE TEMP TABLE measures(n INTEGER);
    CREATE TEMP TRIGGER reward_measure_insert AFTER INSERT ON reward_progress BEGIN INSERT INTO measures VALUES(1); END;
    CREATE TEMP TRIGGER reward_measure_update AFTER UPDATE ON reward_progress BEGIN INSERT INTO measures VALUES(1); END;`);
  const rows = csv.trimEnd().split(/\r?\n/);
  const many = [
    ...rows,
    ...rows.slice(1).map((r) => r.replaceAll('Nov 22, 2026', 'Nov 23, 2026')),
  ].join('\n');
  const first = healthAction(db, 'me', 'import', { csv: many });
  assert.equal(first.created, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM measures').get().n, 1);
  healthAction(db, 'me', 'import', { csv: many });
  assert.equal(db.prepare('SELECT count(*) AS n FROM measures').get().n, 1);
  const initial = achievementView(db, 'me').find((x) => x.id === 'gym-slip');
  const [a, b] = db
    .prepare("SELECT id,version FROM activities WHERE owner_id='me' ORDER BY local_date")
    .all();
  healthAction(db, 'me', 'merge', { keepId: a.id, mergeId: b.id });
  assert.equal(rewardMetrics(db, 'me').workoutDays, 1);
  healthAction(db, 'me', 'unmerge', { mergeId: b.id });
  assert.equal(rewardMetrics(db, 'me').workoutDays, 2);
  const removed = db
    .prepare("SELECT id,version FROM activities WHERE owner_id='me'")
    .all()
    .map((r) => healthAction(db, 'me', 'delete', r));
  assert.equal(rewardMetrics(db, 'me').workoutDays, 0);
  const after = achievementView(db, 'me').find((x) => x.id === initial.id);
  assert.equal(after.unlockedAt, initial.unlockedAt);
  assert.equal(after.progress, 0);
  const packet = rewardPulse(db, 'me', 'pulse', { interactive: false }).notice;
  assert.equal(packet.items.filter((x) => x.id === 'gym-slip').length, 1);
  acknowledgeReward(db, 'me', packet.id);
  for (const r of removed) healthAction(db, 'me', 'restore', r);
  assert.equal(rewardPulse(db, 'me', 'again', { interactive: false }).notice, null);
  assert.throws(
    () => domainAction(db, 'me', 'achievement.define', { title: '自己写' }),
    (e) => e.status === 410,
  );
});
test('同批成就一次领取、幂等重发、过期再领、确认不会被其他玩家执行', (t) => {
  const { db, log } = fixture(t);
  log('health', { details: { life: 70 } });
  let ms = Date.now();
  const env = { now: () => ms, random: () => 0 };
  const pulse = (key, interactive = false) =>
    rewardPulse(db, 'me', key, { interactive }, env).notice;
  const seen = pulse('one');
  assert.equal(seen.kind, 'achievement');
  assert.equal(seen.items.length, 2);
  assert.deepEqual(pulse('one'), seen);
  assert.throws(
    () => rewardPulse(db, 'me', 'one', { interactive: true }, env),
    (e) => e.status === 409,
  );
  assert.equal(pulse('other-device', true), null);
  assert.throws(
    () => acknowledgeReward(db, 'peer', seen.id),
    (e) => e.status === 404,
  );
  ms += 120001;
  const again = pulse('retry');
  assert.equal(again.id, seen.id);
  assert.equal(pulse('one'), null);
  acknowledgeReward(db, 'me', again.id);
  acknowledgeReward(db, 'me', again.id);
  assert.equal(pulse('retry'), null);
  assert.equal(pulse('after-ack', true), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM reward_deliveries').get().n, 1);
  assert.equal(rewardPulse(db, 'unknown', 'before-save', { interactive: true }, env).notice, null);
  assert.equal(db.prepare("SELECT 1 FROM players WHERE id='unknown'").get(), undefined);
});
test('只在有互动的空档抽签，每日限次，跨轮不连出同一事件，八个事件轮完仍可再遇见', (t) => {
  const { db } = fixture(t);
  let ms = Date.parse('2026-06-02T00:00:00Z'),
    chance = 0.9,
    randomCalls = 0,
    seq = 0;
  const env = {
    now: () => ms,
    random: () => {
      randomCalls++;
      return chance;
    },
  };
  const pulse = (interactive) =>
    rewardPulse(db, 'me', 'draw-' + seq++, { interactive }, env).notice;
  assert.equal(pulse(false), null);
  assert.equal(randomCalls, 0);
  assert.equal(pulse(true), null);
  const firstTry = randomCalls;
  assert.equal(pulse(true), null);
  assert.equal(randomCalls, firstTry);
  ms += DAY;
  chance = 0;
  const encountered = [];
  for (let i = 0; i < HIDDEN_EVENTS.length + 2; i++) {
    const item = pulse(true);
    assert.ok(item);
    assert.equal(item.kind, 'event');
    assert.ok(HIDDEN_EVENTS.some((x) => x.id === item.itemId && x.title === item.title));
    assert.notEqual(item.itemId, encountered.at(-1));
    encountered.push(item.itemId);
    acknowledgeReward(db, 'me', item.id);
    ms += DAY;
    assert.equal(pulse(true), null);
    ms += 2 * DAY;
  }
  assert.equal(new Set(encountered.slice(0, HIDDEN_EVENTS.length)).size, HIDDEN_EVENTS.length);
  assert.equal(new Set(encountered.slice(HIDDEN_EVENTS.length)).size, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activities').get().n, 0);
  assert.equal(
    rewardPulse(db, 'peer', 'its-draw', { interactive: true }, env).notice.kind,
    'event',
  );
});
test('两个独立 SQLite 写连接并发领取，只有一个得到通知，重启保留确认', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), '01player-reward-race-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'player.sqlite');
  const db = openStore(path);
  ensurePlayer(db, 'me');
  command(db, 'me', 'once', { route: 'domains/journal.add' }, () =>
    domainAction(db, 'me', 'journal.add', { title: '课间随记' }),
  );
  db.close();
  const start = new SharedArrayBuffer(4),
    workers = [];
  const workerSource = `
    const {parentPort,workerData:d}=require('node:worker_threads');
    (async()=>{const {openStore}=await import(d.dbUrl),{rewardPulse}=await import(d.rewardUrl);
      const db=openStore(d.path);const gate=new Int32Array(d.start);parentPort.postMessage('ready');Atomics.wait(gate,0,0);
      const result=rewardPulse(db,'me',d.key,{interactive:false});db.close();parentPort.postMessage(result);})().catch(e=>{throw e;});`;
  for (const key of ['mobile', 'desktop'])
    workers.push(
      new Worker(workerSource, {
        eval: true,
        workerData: {
          path,
          key,
          start,
          dbUrl: new URL('../server/db.mjs', import.meta.url).href,
          rewardUrl: new URL('../server/rewards.mjs', import.meta.url).href,
        },
      }),
    );
  t.after(async () => {
    await Promise.all(workers.map((w) => w.terminate()));
  });
  await Promise.all(workers.map((w) => once(w, 'message')));
  const result = Promise.all(workers.map((w) => once(w, 'message')));
  const gate = new Int32Array(start);
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0, 2);
  const claims = (await result).map(([payload]) => payload.notice).filter(Boolean);
  assert.equal(claims.length, 1);
  const reloaded = openStore(path);
  acknowledgeReward(reloaded, 'me', claims[0].id);
  reloaded.close();
  const final = openStore(path);
  assert.equal(rewardPulse(final, 'me', 'new', { interactive: false }).notice, null);
  final.close();
});
