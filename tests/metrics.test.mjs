import test from 'node:test';
import assert from 'node:assert/strict';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { METRICS, metricEvidence, recordedMetrics, storedMetrics } from '../src/metrics.js';

function player(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const owner = 'player-metrics';
  ensurePlayer(db, owner, { timezone: 'Asia/Shanghai' });
  const command = (action, body) => healthAction(db, owner, action, body);
  const log = (kind, title, startedAt, details = {}) =>
    command('log', { kind, title, startedAt, details });
  const read = () => healthView(db, owner);
  const meters = () => {
    const { states } = read();
    return Object.fromEntries(METRICS.map((m) =>
      [m.key, metricEvidence(m, states.find((s) => s.metric === m.storageKey))],
    ));
  };
  return { command, log, read, meters };
}

const morning = '2026-11-20T00:00:00.000Z';
const lunch = '2026-11-20T04:00:00.000Z';
const evening = '2026-11-20T11:00:00.000Z';

test('旧档案的饱食度 80 显示为饥饿值 20；记录一餐后为 8，能追溯到自评和餐食', (t) => {
  const { command, log, read, meters } = player(t);
  const original = log('health', '起床时自评', morning, { satiety: 80 });
  const hunger = meters().hunger;
  assert.equal(hunger.label, '饥饿值');
  assert.equal(hunger.value, 20);
  assert.equal(hunger.source, 'self');
  assert.equal(hunger.at, morning);
  assert.deepEqual(hunger.baseline, { activityId: original.id, value: 20 });

  const meal = log('meal', '午饭', lunch);
  const derived = meters().hunger;
  assert.equal(derived.value, 8);
  assert.equal(derived.at, lunch);
  assert.equal(derived.source, 'rule');
  assert.equal(derived.activityId, meal.id);
  assert.deepEqual(derived.baseline, hunger.baseline);
  assert.deepEqual(derived.changes.map(({ activityId, delta }) => [activityId, delta]), [[meal.id, -12]]);
  assert.match(derived.changes[0].reason, /减少 12 点饥饿值/);
  assert.equal(read().states.find((s) => s.metric === 'satiety').value, 92);

  const historical = read().records.find((r) => r.id === original.id);
  assert.equal(historical.details.satiety, 80);
  assert.equal(recordedMetrics(historical.details).find((m) => m.key === 'hunger').value, 20);
  const removal = command('delete', { id: meal.id, version: meal.version });
  assert.deepEqual(meters().hunger, hunger);
  command('restore', { id: meal.id, version: removal.version });
  assert.deepEqual(meters().hunger, derived);
});

test('自定义餐食使用实际变化量；封顶时为真零，缺少基线时四项保持未记录', (t) => {
  const { log, read, meters } = player(t);
  log('meal', '尚未自评的一餐', morning, { satietyGain: 18 });
  const empty = Object.values(meters());
  assert.deepEqual(empty.map((m) => m.label), ['健康值', '体力值', '饥饿值', '恢复值']);
  for (const m of empty) {
    assert.equal(m.value, null);
    assert.equal(m.at, null);
    assert.equal(m.source, null);
    assert.deepEqual(m.changes, []);
  }

  log('health', '午后自评', lunch, { satiety: 93 });
  const meal = log('meal', '晚餐', evening, { satietyGain: 25 });
  assert.equal(read().states.find((s) => s.metric === 'satiety').value, 100);
  const capped = meters().hunger;
  assert.equal(capped.value, 0);
  assert.equal(capped.baseline.value, 7);
  assert.equal(capped.changes.length, 1);
  assert.equal(capped.changes[0].activityId, meal.id);
  assert.equal(capped.changes[0].delta, -7);
  assert.match(capped.changes[0].reason, /本餐.*饥饿值/);
  assert.equal(meters().energy.value, null);

  assert.deepEqual(storedMetrics({ hunger: 0 }), { satiety: 100 });
  assert.deepEqual(storedMetrics({ hunger: 100 }), { satiety: 0 });
  assert.deepEqual(storedMetrics({ hunger: '', energy: null }), {});
});

test('单项自评独立落库并保留其他状态的来源时间；旧记录也可双向更正', (t) => {
  const { command, log, read, meters } = player(t);
  log('health', '早晨状态', morning, { life: 86, energy: 0, satiety: 80, recovery: 55 });
  log('meal', '午饭', lunch);
  const before = meters();
  const latest = log('health', '只更新饥饿值', evening, storedMetrics({ hunger: 100 }));
  const after = meters();
  for (const key of ['life', 'energy', 'recovery']) assert.deepEqual(after[key], before[key]);
  assert.equal(after.energy.value, 0);
  assert.equal(after.energy.at, morning);
  assert.equal(after.hunger.value, 100);
  assert.equal(after.hunger.at, evening);
  assert.equal(after.hunger.source, 'self');
  assert.equal(after.hunger.baseline.activityId, latest.id);
  assert.deepEqual(after.hunger.changes, []);
  assert.deepEqual(read().records.find((r) => r.id === latest.id).details, { satiety: 0 });

  command('update', { id: latest.id, version: latest.version, details: storedMetrics({ hunger: 0 }) });
  const corrected = read().records.find((r) => r.id === latest.id);
  assert.deepEqual(corrected.details, { satiety: 100 });
  assert.equal(recordedMetrics(corrected.details).find((m) => m.key === 'hunger').value, 0);
  assert.equal(meters().hunger.at, evening);
  assert.deepEqual(meters().life, before.life);
});
