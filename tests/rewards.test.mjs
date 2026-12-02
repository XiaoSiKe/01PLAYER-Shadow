import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { healthAction } from '../server/health.mjs';
import {
  acknowledgeReward,
  rewardPulse,
} from '../server/rewards.mjs';
import { HIDDEN_EVENTS } from '../shared/reward-catalog.js';

const DAY = 86400000;
function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['me', 'peer']) ensurePlayer(db, id);
  return { db };
}
test('旧成就投递与回执不再返回或阻塞状态事件，业务写入不产生新成就', t => {
  const { db } = fixture(t);
  const ms = Date.now();
  const stamp = new Date(ms).toISOString();
  db.prepare(`INSERT INTO reward_deliveries(id,owner_id,kind,created_at,claim_key,claim_until_ms)
    VALUES('old','me','achievement',?,'old-key',?)`).run(stamp, ms + 120000);
  db.prepare("INSERT INTO reward_pulses VALUES('me','old-key',0,?,'old')").run(ms);
  db.prepare("INSERT INTO reward_unlocks VALUES('me','old-unlock',?,1,NULL)").run(stamp);

  domainAction(db, 'me', 'vehicle.save', { name: '校车' });
  healthAction(db, 'me', 'log', { kind: 'health', title: '自评', details: { life: 15 } });
  const pulse = key => rewardPulse(db, 'me', key, { interactive:false }, { now: () => ms + 1 }).notice;
  assert.equal(pulse('old-key'), null);
  assert.throws(() => acknowledgeReward(db, 'me', 'old'), { status:404 });
  assert.equal(pulse('new-key').kind, 'chapter');
  assert.deepEqual(db.prepare('SELECT achievement_id FROM reward_unlocks').all().map(row => row.achievement_id), ['old-unlock']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reward_progress').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reward_dirty').get().n, 0);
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
  healthAction(db, 'me', 'log', { kind:'health', title:'自评', details:{life:15} });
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
