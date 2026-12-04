import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, ensurePlayer } from '../server/db.mjs';
import { domainAction, domainView, liveDomainFields } from '../server/domains.mjs';
import { readPlayerState } from '../server/player-state.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { healthEvidence } from '../server/health-evidence.mjs';
import { rewardPulse } from '../server/rewards.mjs';

const stamp = Date.parse('2026-11-22T03:00:00Z');
function open(t, path = ':memory:') {
  const db = openStore(path);
  t.after(() => db.close());
  return db;
}

test('个人状态保留零步和历史睡眠，更正、删除与其他账号隔离', t => {
  const db = open(t);
  for (const id of ['a','b']) ensurePlayer(db,id);
  const log = (owner, kind, details) => healthAction(db,owner,'log',{kind,title:kind,localDate:'2026-11-21',details});
  const steps = log('a','steps',{steps:0});
  const pulse = log('a','heart_rate',{bpm:62});
  log('b','heart_rate',{bpm:80});
  healthAction(db,'a','log',{kind:'sleep',title:'夜间睡眠',localDate:'2026-11-19',durationMinutes:420});
  domainAction(db,'a','journal.add',{kind:'mood',title:'平静',localDate:'2026-11-20'});
  domainAction(db,'a','journal.add',{kind:'journal',title:'普通日记',localDate:'2026-11-22'});
  const readings = owner => getState(db,owner).health.profileReadings;
  assert.deepEqual(Object.fromEntries(Object.entries(readings('a')).map(([k,rows])=>[k,rows.map(r=>r.value)])),
    {sleep:[420],mood:['平静'],heart:[62],steps:[0]});
  healthAction(db,'a','update',{id:pulse.id,version:1,details:{bpm:65}});
  healthAction(db,'a','delete',{id:steps.id,version:1});
  assert.deepEqual(readings('a').heart.map(r=>r.value),[65]);
  assert.deepEqual(readings('a').steps,[]);
  assert.deepEqual(readings('b').heart.map(r=>r.value),[80]);
  assert.throws(()=>log('a','steps',{steps:-1}), /步数/);
});
const getState = (db, id, at = stamp, zone = 'Asia/Shanghai', compact = false) =>
  readPlayerState(db, { id, name: id, role: 'member' }, zone, false, at, { compact });

test('会员状态按账号和到期时刻读取', t => {
  const db = open(t);
  for (const id of ['a', 'b']) ensurePlayer(db, id);
  assert.equal(getState(db, 'a').membership, null);
  const expiry = stamp + 86_400_000;
  db.prepare('INSERT INTO player_memberships(owner_id,plan,expires_ms) VALUES(?,?,?)').run('a', '进阶版', expiry);
  assert.equal(getState(db, 'a').membership.expiresAt, expiry);
  assert.equal(getState(db, 'a').membership.plan, '进阶版');
  assert.equal(getState(db, 'b').membership, null);
  assert.equal(getState(db, 'a', expiry).membership, null);
});

function reused(db, owner, at = stamp, compact = false) {
  const count = db.prepare('SELECT total_changes() AS n');
  const before = count.get().n;
  const result = getState(db, owner, at, undefined, compact);
  assert.equal(count.get().n, before, '有效缓存无需重新写入归属标记');
  return result;
}

test('跨玩家写入和节律轮询保留本人的缓存，本人头像与成就仍然读取最新状态', (t) => {
  const db = open(t);
  for (const id of ['a', 'b', 'c']) ensurePlayer(db, id);
  domainAction(db, 'a', 'journal.add', { title: '影像随记' });
  const warm = getState(db, 'a');
  healthAction(db, 'b', 'log', {
    kind: 'workout',
    title: '只能我看见',
    localDate: '2026-11-22',
  });
  warm.health.records.push({ title: '篡改返回对象' });
  const received = reused(db, 'a');
  assert.deepEqual(received.health.records.map(row => row.title), ['影像随记']);
  received.domains.journals.push({ title: '修改后的副本' });
  assert.ok(received.domains.achievements.some(item => item.unlocked));
  assert.ok(!JSON.stringify(received).includes('只能我看见'));
  const profile = db.prepare(
    "INSERT INTO player_settings(owner_id,avatar,preferences) VALUES(?,?,'{}')",
  );
  profile.run('a', '{"color":"#123456"}');
  assert.equal(getState(db, 'a').player.avatar.color, '#123456');
  for (let i = 0; i < 5; i++) {
    rewardPulse(db, 'a', 'foreground-' + i, { interactive: false });
    rewardPulse(db, 'b', 'foreground-' + i, { interactive: false });
    domainAction(db, 'b', 'journal.add', {
      kind: 'diary',
      title: '同伴的私人记录',
      text: '私密感想',
    });
    assert.deepEqual(reused(db, 'a').domains.journals.map(row => row.title), ['影像随记']);
  }
  const current = reused(db, 'a');
  assert.deepEqual(getState(db, 'c').domains.journals, []);
  const fresh = domainView(db, 'a', {
    stamp: new Date(stamp).toISOString(),
  });
  Object.assign(fresh, liveDomainFields(db, 'a', { sparseAchievements:true }));
  assert.deepEqual(current.domains, fresh);
});

test('已提交、回滚、第二连接和删除重导入的缓存边界', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'player-state-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'history.sqlite'),
    db = open(t, file),
    other = open(t, file);
  ensurePlayer(db, 'a');
  const blank = getState(db, 'a');
  db.exec('BEGIN IMMEDIATE');
  healthAction(db, 'a', 'log', { kind: 'meal', title: '回滚', localDate: '2026-11-22' });
  assert.deepEqual(getState(other, 'a').health.records, []);
  db.exec('ROLLBACK');
  assert.deepEqual(getState(db, 'a').health, blank.health);
  const csv =
    'title,start_time,end_time,exercise_title,set_index,set_type,reps\n训练,2026-11-22T03:00:00Z,2026-11-22T03:30:00Z,划船,0,normal,8';
  healthAction(other, 'a', 'import', { csv });
  const after = getState(db, 'a');
  assert.notEqual(after.health, blank.health);
  assert.equal(after.health.records[0].durationMinutes, 30);
  healthAction(db, 'a', 'import', { csv });
  assert.equal(getState(db, 'a').health.imports.length, 2);
  const [rec] = getState(db, 'a').health.records;
  const removed = healthAction(other, 'a', 'delete', { id: rec.id, version: rec.version });
  healthAction(other, 'a', 'purge', { id: rec.id, version: removed.version });
  healthAction(other, 'a', 'import', { csv });
  assert.deepEqual(getState(db, 'a').health.records, []);
  assert.deepEqual(
    JSON.parse(JSON.stringify(getState(db, 'a').health)),
    JSON.parse(JSON.stringify(healthView(db, 'a', { stamp }))),
  );
});

test('不写入数据也会跨越当地午夜、切换时区和课程截止时间，访客时区独立', (t) => {
  const db = open(t);
  ensurePlayer(db, 'a', { timezone: 'Pacific/Honolulu' });
  const edge = Date.parse('2026-11-22T10:00:00Z');
  const course = domainAction(db, 'a', 'course.save', {
    title: '临界时间课程',
    startsAt: '2026-11-22T09:00:00Z',
    endsAt: '2026-11-22T10:15:00Z',
    location: '教室',
  });
  const past = getState(db, 'a', edge - 1),
    today = getState(db, 'a', edge);
  assert.equal(past.health.weekly.to, '2026-11-21');
  assert.equal(today.health.weekly.to, '2026-11-22');
  assert.equal(today.domains.upcoming[0].id, course.id);
  const end = edge + 15 * 60000;
  assert.equal(getState(db, 'a', end).domains.upcoming[0].id, course.id);
  assert.deepEqual(getState(db, 'a', end + 1).domains.upcoming, []);
  ensurePlayer(db, 'a', { timezone: 'Pacific/Kiritimati' });
  assert.equal(getState(db, 'a', end + 1).health.weekly.to, '2026-11-23');
  assert.equal(getState(db, 'a', edge - 1).health.weekly.to, '2026-11-22');
  const guestBefore = getState(db, 'visitor', edge - 1, 'Pacific/Honolulu');
  assert.equal(guestBefore.player.persisted, false);
  assert.equal(guestBefore.health.weekly.to, '2026-11-21');
  assert.equal(
    getState(db, 'visitor', edge - 1, 'Pacific/Kiritimati').health.weekly.to,
    '2026-11-22',
  );
});

test('千日混合资料按批次计算旧基线，连续读取及其他玩家写入复用私人投影', (t) => {
  const db = open(t);
  ensurePlayer(db, 'old');
  ensurePlayer(db, 'active');
  const insert = db.prepare(
    "INSERT INTO activities(id,owner_id,kind,title,local_date,timezone,created_at,updated_at,sort_time,duration_minutes) VALUES(?,'old',?,'样例',?,'Asia/Shanghai',?,?,'08:00:00',10)",
  );
  const input = db.prepare(
    "INSERT INTO activity_inputs(owner_id,activity_id,title,local_date,timezone,notes,details,tags) VALUES('old',?,'样例',?,'Asia/Shanghai','',?,'[]')",
  );
  const journal = db.prepare(
    "INSERT INTO journals(id,owner_id,activity_id,kind,created_at) VALUES(?,'old',?,'note',?)",
  );
  const observed = db.prepare("INSERT INTO health_observations VALUES('old',?,?,50)");
  const source = db.prepare(
    "INSERT INTO activity_sources VALUES('old',?,'hevy-csv','file',?,'digest')",
  );
  db.exec('BEGIN');
  for (let i = 0; i < 12000; i++) {
    const date = new Date(stamp - (999 - Math.floor(i / 12)) * 86400000).toISOString(),
      id = 'item-' + i;
    const kind = i === 0 ? 'health' : ['workout', 'meal', 'rest'][(i % 12) - 1] || 'journal';
    insert.run(id, kind, date.slice(0, 10), date, date);
    input.run(
      id,
      date.slice(0, 10),
      kind === 'health' ? '{"life":50,"energy":50,"satiety":50,"recovery":50}' : '{}',
    );
    if (kind === 'health')
      for (const m of ['life', 'energy', 'satiety', 'recovery']) observed.run(id, m);
    if (kind === 'workout') source.run(id, id);
    if (kind === 'journal') journal.run('diary-' + id, id, date);
  }
  db.exec('COMMIT; ANALYZE');
  const start = performance.now(),
    first = getState(db, 'old', stamp, undefined, true),
    cold = performance.now() - start;
  assert.equal(first.health.records.length, 40);
  const full = reused(db, 'old');
  assert.equal(full.health.states.find((r) => r.metric === 'energy').changes.length, 999);
  assert.equal(full.health.states.find((r) => r.metric === 'satiety').changes.length, 999);
  assert.deepEqual(
    first.health.states,
    full.health.states.map(({ metric, value, at, source }) => ({ metric, value, at, source })),
  );
  const fullBytes = Buffer.byteLength(JSON.stringify(full.health.states));
  const compactBytes = Buffer.byteLength(JSON.stringify(first.health.states));
  assert.ok(compactBytes < 500 && fullBytes > compactBytes * 100);
  t.diagnostic('状态数组字节 ' + fullBytes + ' → ' + compactBytes);
  const previousPayload = { ...first, health: { ...first.health, states: full.health.states } };
  t.diagnostic('首页响应字节 ' + Buffer.byteLength(JSON.stringify(previousPayload)) +
    ' → ' + Buffer.byteLength(JSON.stringify(first)));
  let pages = 0;
  for (const metric of full.health.states) {
    const changes = [];
    let cursor = null;
    do {
      const page = healthEvidence(db, 'old', { metric: metric.metric, cursor });
      assert.ok(page.changes.length <= 20);
      assert.equal(page.baseline.activityId, metric.baseline.activityId);
      assert.equal(page.baseline.value, metric.baseline.value);
      assert.equal(page.totalChanges, metric.changes.length);
      changes.push(...page.changes.map(({ activityId, delta, reason }) => ({ activityId, delta, reason })));
      cursor = page.nextCursor;
      pages++;
      assert.ok(pages <= 102, '千日档案翻页应能到达最后一页');
    } while (cursor);
    assert.deepEqual(changes, metric.changes.toReversed());
  }
  assert.equal(pages, 102);
  const repeated = [];
  for (let i = 0; i < 8; i++) {
    domainAction(db, 'active', 'journal.add', { title: '其他玩家写入' + i });
    rewardPulse(db, 'old', 'quiet-' + i, { interactive: false });
    const s = performance.now(),
      actual = reused(db, 'old', stamp, true);
    repeated.push(performance.now() - s);
    assert.equal(actual.health.states[0].value, first.health.states[0].value);
    assert.equal(actual.domains.journals.length, first.domains.journals.length);
  }
  const ws = performance.now();
  healthAction(db, 'old', 'log', { kind: 'meal', title: '最后一餐', localDate: '2026-11-22' });
  const writeMs = performance.now() - ws;
  const t0 = performance.now(),
    after = getState(db, 'old', stamp, undefined, true),
    reloadMs = performance.now() - t0;
  assert.equal(
    reused(db, 'old').health.states.find((r) => r.metric === 'satiety').changes.length,
    1000,
  );
  assert.notEqual(after.health, first.health);
  t.diagnostic(
    '12,000条活动、1,000天，毫秒。首次 ' +
      cold.toFixed(1) +
      '，另一个玩家写入及本人轮询后读取中位数 ' +
      repeated.toSorted((a, b) => a - b)[4].toFixed(1) +
      '，写入本账号记录 ' +
      writeMs.toFixed(1) +
      '，其后重新读取 ' +
      reloadMs.toFixed(1),
  );
  assert.ok(cold < 2000, '历史资料首屏出现按每条依据重复扫全库的回归');
});
