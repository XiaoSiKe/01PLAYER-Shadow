import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensurePlayer } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { taskSearch } from '../server/planning.mjs';
import { startBenchmarkService } from './benchmark-service.mjs';

const perOwner = 24_000;
const blocks = 5, readsPerBlock = 5;
const compare = process.argv.includes('--compare-index');
assert.ok(process.argv.slice(2).every(arg => arg === '--compare-index'));
const keyword = '图稿%_（CAD）';
const dir = await mkdtemp(join(tmpdir(), '01player-task-search-'));
let service, db;
try {
  service = await startBenchmarkService(dir);
  const { origin } = service;
  async function register(email) {
    const response = await fetch(origin + '/api/community/register', {
      method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'X-Community-Request': '1' },
      body: JSON.stringify({ name: '检索验收', email, password: 'local-search-fixture-2026' }),
    });
    assert.equal(response.status, 200);
    return { user: (await response.json()).user, cookie: response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ') };
  }
  const { user, cookie } = await register('search@example.test');
  const other = await register('second@example.test');
  db = new DatabaseSync(join(dir, 'player.sqlite'));
  const expected = { broad: 0, literal: 0, goal: 0, missing: 0 };
  let firstGoal;
  db.exec('PRAGMA foreign_keys=ON; BEGIN');
  const add = db.prepare(`INSERT INTO tasks(id,owner_id,goal_id,title,status,priority,due_date,created_at,updated_at,deleted_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  for (const [index, owner] of [user.id, other.user.id].entries()) {
    ensurePlayer(db, owner, { timezone: 'Asia/Shanghai' });
    const goal = domainAction(db, owner, 'goal.save', { title: '场地调研' }).id;
    if (!index) firstGoal = goal;
    for (let i = 0; i < perOwner; i++) {
      const literal = i % 23 === 0, grouped = i % 4 === 0, deleted = i % 121 === 0;
      const date = '2025-11-' + String(i % 28 + 1).padStart(2, '0');
      add.run(index + '-' + i, owner, grouped ? goal : null, '档案 / ' + (literal ? keyword : '场地调研') + ' ' + i,
        i % 7 ? 'open' : 'done', i % 3, i % 9 ? date : null, date, date, deleted ? date : null);
      if (!index && !deleted) {
        expected.broad++;
        if (literal) expected.literal++;
        if (literal && grouped) expected.goal++;
      }
    }
  }
  db.exec('COMMIT');

  function explain(params) {
    const statements = [];
    const tracer = { isTransaction: true, prepare(sql) {
      const statement = db.prepare(sql);
      if (sql.includes('FROM active_tasks')) statements.push(statement);
      return statement;
    } };
    taskSearch(tracer, user.id, params);
    return statements.map(statement => db.prepare('EXPLAIN QUERY PLAN ' + statement.expandedSQL).all().map(row => row.detail));
  }
  const cases = [
    ['literal', { q: keyword }], ['goal', { q: keyword, goalId: firstGoal }],
    ['broad', { q: '档案' }], ['missing', { q: '没有记录的标题' }],
  ];
  const modes = compare ? ['withoutIndex', 'withIndex'] : ['withIndex'];
  const results = Object.fromEntries(modes.map(mode => [mode, Object.fromEntries(cases.map(([name]) => [name, { samples: [] }]))]));
  const indexSql = db.prepare("SELECT sql FROM sqlite_schema WHERE name='tasks_search_titles'").get().sql;
  async function readCase(name, params) {
    const start = performance.now();
    const response = await fetch(origin + '/api/player/v1/tasks/search?' + new URLSearchParams(params),
      { headers: { cookie, 'X-Player-Identity': user.id } });
    assert.equal(response.status, 200);
    const data = await response.json();
    const elapsed = performance.now() - start;
    assert.equal(data.count, expected[name]);
    assert.equal(data.items.length, Math.min(20, expected[name]));
    assert.ok(data.items.every(row => row.id.startsWith('0-') && row.title.includes(params.q) && !row.deletedAt &&
      (!params.goalId || row.goalId === params.goalId)));
    return elapsed;
  }
  for (let block = 0; block < blocks; block++) {
    for (const mode of modes) {
      if (compare) db.exec(mode === 'withIndex' ? indexSql : 'DROP INDEX tasks_search_titles');
      for (const [name, params] of cases) {
        if (!block) results[mode][name].plan = explain(params);
        await readCase(name, params);
      }
      for (let i = 0; i < readsPerBlock; i++) {
        for (const [name, params] of cases) results[mode][name].samples.push(await readCase(name, params));
      }
    }
  }
  const stats = samples => {
    samples.sort((a, b) => a - b);
    const at = fraction => Number(samples[Math.ceil(samples.length * fraction) - 1].toFixed(2));
    return { p50ms: at(.5), p95ms: at(.95), minMs: at(1 / samples.length), maxMs: at(1) };
  };
  const report = {};
  for (const mode of modes) {
    report[mode] = {};
    for (const [name] of cases) {
      const { samples, plan } = results[mode][name];
      report[mode][name] = { count: expected[name], ...stats(samples), plan };
    }
  }
  console.log(JSON.stringify({ node: process.version, sqlite: db.prepare('SELECT sqlite_version() AS version').get().version,
    perOwner, owners: 2, blocks, sequentialHttpReadsPerCase: blocks * readsPerBlock, results: report }, null, 2));
} finally {
  db?.close();
  if (service) {
    service.child.kill();
    await service.exited;
  }
  await rm(dir, { recursive: true, force: true });
}
