import test from 'node:test';
import assert from 'node:assert/strict';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { domainView } from '../server/domains.mjs';

test('多年档案使用时间线索引，首屏有界，游标分页无重叠', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'history');
  const fact = db.prepare(
    "INSERT INTO activities(id,owner_id,kind,title,local_date,timezone,created_at,updated_at,sort_time) VALUES(?,'history','other','样例',?,'Asia/Shanghai',?,?,'08:00:00')",
  );
  const input = db.prepare(
    "INSERT INTO activity_inputs(owner_id,activity_id,title,local_date,timezone,notes,details,tags) VALUES('history',?,'样例',?,'Asia/Shanghai','','{}','[]')",
  );
  const diary = db.prepare(
    "INSERT INTO journals(id,owner_id,activity_id,kind,created_at) VALUES(?,'history',?,'note',?)",
  );
  const start = Date.now() - 999 * 86400000;
  db.exec('BEGIN');
  for (let i = 0; i < 12000; i++) {
    const stamp = new Date(start + Math.floor(i / 12) * 86400000).toISOString(),
      day = stamp.slice(0, 10);
    const key = 'life-' + i;
    fact.run(key, day, stamp, stamp);
    input.run(key, day);
    diary.run('journal-' + i, key, stamp);
  }
  db.exec('COMMIT; ANALYZE');
  assert.match(
    db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT id FROM activities WHERE owner_id=? AND deleted_at IS NULL AND merged_into IS NULL ORDER BY local_date DESC,sort_time DESC,id DESC LIMIT 40',
      )
      .all('history')
      .map((r) => r.detail)
      .join('\n'),
    /activity_timeline/,
  );
  const durations = [];
  let first, domain;
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    first = healthView(db, 'history');
    domain = domainView(db, 'history');
    durations.push(performance.now() - start);
  }
  assert.equal(first.records.length, 40);
  const ordered = domainView(db, 'history', { full: true }).journals;
  assert.deepEqual(domain.journals, ordered.slice(0, 60));
  // Many recent activities have no journal. The bounded probe must still
  // return a full, correctly ordered page reaching into older calendar days.
  const unlink = db.prepare('DELETE FROM journals WHERE owner_id=? AND id=?');
  db.exec('BEGIN');
  for (const row of ordered.slice(0, 150)) unlink.run('history', row.id);
  db.exec('COMMIT');
  assert.deepEqual(domainView(db, 'history').journals, ordered.slice(150, 210));
  const second = healthView(db, 'history', { cursor: first.nextCursor });
  assert.equal(new Set([...first.records, ...second.records].map((r) => r.id)).size, 80);
  const sorted = durations.toSorted((a, b) => a - b);
  t.diagnostic(
    '12,000 天志与活动 / 1,000 天，五次首屏查询耗时 ' +
      sorted.map((n) => Math.round(n)).join('、') +
      ' ms',
  );
  assert.ok(sorted[2] < 2000, '本地首屏性能回归（中位数超过 2 秒）');
});

test('两位玩家各有两千条训练来源时，首屏只在本人记录中推荐训练匹配', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const fact = db.prepare(`INSERT INTO activities(id,owner_id,kind,title,local_date,timezone,
    started_at,created_at,updated_at,sort_time) VALUES(?,?,?,?,?,'UTC',?,?,?,?)`);
  let lastDay;
  db.exec('BEGIN');
  for (const owner of ['account-a', 'account-b']) {
    ensurePlayer(db, owner, { timezone: 'UTC' });
    for (let day = 0; day < 1000; day++) {
      lastDay = new Date(Date.UTC(2020, 0, day + 1)).toISOString().slice(0, 10);
      for (let slot = 0; slot < 12; slot++) {
        const key = owner + '-' + day + '-' + slot;
        const time = slot % 2 ? '07:30:00' : '07:00:00';
        const stamp = lastDay + 'T' + time + '.000Z';
        fact.run(
          key,
          owner,
          slot < 2 ? 'workout' : 'journal',
          key,
          lastDay,
          stamp,
          stamp,
          stamp,
          time,
        );
      }
    }
  }
  db.exec(`INSERT INTO activity_inputs(owner_id,activity_id,title,local_date,timezone,started_at,notes,details,tags)
    SELECT owner_id,id,title,local_date,timezone,started_at,'','{}','[]' FROM activities;
    INSERT INTO activity_sources(owner_id,activity_id,provider,account,external_id,content_hash)
    SELECT owner_id,id,'hevy-api',owner_id,id,'fixture' FROM activities WHERE kind='workout';
    COMMIT`);

  const note = { kind: 'workout', title: '早上练上肢', localDate: lastDay, period: 'morning' };
  healthAction(db, 'account-b', 'log', note);
  const elapsed = [];
  for (let n = 0; n < 5; n++) {
    const start = performance.now();
    const page = healthView(db, 'account-a');
    elapsed.push(performance.now() - start);
    assert.deepEqual(page.candidates, []);
    assert.equal(page.records.length, 40);
  }
  const median = elapsed.toSorted((a, b) => a - b)[2];
  t.diagnostic('两位玩家共 24,000 条活动、4,000 条训练来源，首屏中位 ' + median.toFixed(1) + ' ms');
  assert.ok(median < 1000, '训练来源查找超过 1 秒');

  const own = healthAction(db, 'account-a', 'log', note);
  const candidates = healthView(db, 'account-a').candidates;
  assert.deepEqual(
    new Set(candidates.map((row) => row.mergeId)),
    new Set(['account-a-999-0', 'account-a-999-1']),
  );
  assert.ok(candidates.every((row) => row.keepId === own.id));
  healthAction(db, 'account-a', 'keep-separate', candidates[0]);
  assert.deepEqual(healthView(db, 'account-a').candidates, [candidates[1]]);
});
