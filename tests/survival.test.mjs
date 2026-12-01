import test from 'node:test';
import assert from 'node:assert/strict';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction } from '../server/health.mjs';
import { achievementView, acknowledgeReward, rewardPulse } from '../server/rewards.mjs';
import { nextSurvivalChapter, saveSupplies, supplyReport } from '../server/survival.mjs';

function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['me', 'peer']) ensurePlayer(db, owner, { timezone: 'UTC' });
  const base = Date.now() - 200000;
  let serial = 0;
  const funds = (available, daily, version, time = base) => command(db, 'me', 'w' + ++serial,
    { available, daily, version }, () => saveSupplies(db, 'me', { available, daily, version }, new Date(time).toISOString()));
  const health = (life, time = base) => healthAction(db, 'me', 'log', { kind: 'health', title: '自评',
    startedAt: new Date(time).toISOString(), details: { life } });
  const pulse = (key, time = base + 10, owner = 'me') =>
    rewardPulse(db, owner, key, { interactive: false }, { now: () => time }).notice;
  return { db, base, funds, health, pulse };
}

test('按生活费覆盖天数和健康自评分级，跳级只发最高一张，两设备领取与回执幂等', (t) => {
  const { db, base, funds, health, pulse } = fixture(t);
  assert.equal(pulse('empty'), null);
  assert.equal(achievementView(db, 'me').length, 100);
  funds(700.01, 100, 0);
  assert.equal(pulse('above'), null);
  funds(700, 100, 1);
  const one = pulse('first');
  assert.equal(one.itemId, 'survival-1');
  assert.match(one.basis, /生活费/);
  assert.deepEqual(pulse('first'), one);
  assert.equal(pulse('other-device'), null);
  const later = base + 130000;
  assert.equal(pulse('retry-after-lease', later).id, one.id);
  assert.equal(pulse('first', later), null);
  acknowledgeReward(db, 'me', one.id);
  health(25, base + 1);
  const two = pulse('next', later);
  assert.equal(two.itemId, 'survival-2');
  assert.equal(two.basis, '来自最近的健康自评');
  acknowledgeReward(db, 'me', two.id);
  health(15, base + 2);
  funds(100, 100, 2, base + 3);
  const three = pulse('final-stage', later);
  assert.equal(three.eyebrow, '即将到达新副本');
  assert.equal(three.title, '任务目标《存活》');
  assert.equal(three.basis, '来自最近的健康自评和生活费记录');
  assert.equal(pulse('peer-does-not-see', later, 'peer'), null);
  acknowledgeReward(db, 'me', three.id);
  assert.equal(pulse('no-repeat', later + 100), null);
  assert.ok(!achievementView(db, 'me').some((a) => a.hidden));
  assert.equal(supplyReport(db, 'peer'), null);
});

test('直接进入《存活》、恢复后才揭晓额外隐藏成就，重复记录保留首次解锁', (t) => {
  const { db, base, funds, health, pulse } = fixture(t);
  health(80, base - 1000);
  const low = health(12);
  funds(0, 36, 0);
  const chapter = pulse('arrival');
  assert.equal(chapter.itemId, 'survival-3');
  acknowledgeReward(db, 'me', chapter.id);
  // Removing the low value exposes an older healthy report, which cannot earn recovery.
  healthAction(db, 'me', 'delete', { id: low.id, version: 1 });
  funds(361, 36, 1, base + 100);
  const hidden = () => achievementView(db, 'me').filter((a) => a.hidden);
  assert.deepEqual(hidden(), []);
  health(40, base + 200);
  assert.deepEqual(hidden(), []);
  health(41, base + 300);
  const award = hidden()[0];
  assert.equal(award.title, '自己的救世主');
  assert.equal(achievementView(db, 'me').length, 101);
  assert.equal(achievementView(db, 'peer').length, 100);
  const notice = pulse('award', Date.now() + 1);
  assert.equal(notice.items[0].hidden, true);
  assert.equal(notice.items[0].description, '当你意识到世界上根本不存在什么救世主，真正的救世主就在这一刻降临了。');
  acknowledgeReward(db, 'me', notice.id);
  funds(400, 36, 2, Date.now());
  assert.deepEqual(hidden(), [award]);
  assert.equal(pulse('done', Date.now() + 100), null);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('未来和过期的资料、缺值不触发；精确到分，拒绝旧版本覆盖及无效金额', (t) => {
  const { db, base, funds, health } = fixture(t);
  const stage = (time) => nextSurvivalChapter(db, 'me', 'UTC', time)?.eventId;
  const day = 86400000;
  health(12, base - 9 * day);
  health(10, base + day);
  funds(0.03, 0.01, 0, base - 9 * day);
  assert.equal(stage(base), undefined);
  funds(0.03, 0.01, 1);
  assert.equal(stage(base), 'survival-2');
  assert.equal(supplyReport(db, 'me').availableCents, 3);
  funds(0.07, 0.01, 2);
  assert.equal(stage(base), 'survival-1');
  assert.throws(() => funds(0, 1, 2), (e) => e.status === 409);
  for (const [a, b] of [[null, 2], ['--1', 2], [1, 0], ['', 1], ['0.001', 1], ['1e2', 1]])
    assert.throws(() => funds(a, b, 3), (e) => e.status === 400);
  assert.equal(supplyReport(db, 'me').version, 3);
});
