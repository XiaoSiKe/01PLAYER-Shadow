import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  HIDDEN_EVENTS,
  REWARD_METRICS,
  REWARD_TIERS,
  SYSTEM_ACHIEVEMENTS,
} from '../shared/reward-catalog.js';

const pixelIcons = new Set([
  'award',
  'trophy',
  'star',
  'flag',
  'book',
  'growth',
  'heart',
  'workout',
  'compass',
  'chest',
  'clock',
  'bike',
  'write',
  'calendar',
  'vehicle',
  'plane',
  'bell',
  'map',
  'ticket',
]);

test('98 个个人成就使用稳定 ID，五个难度依次展示', () => {
  assert.equal(SYSTEM_ACHIEVEMENTS.length, 98);
  assert.equal(REWARD_TIERS.length, 5);
  assert.equal(new Set(REWARD_TIERS).size, 5);
  assert.equal(new Set(SYSTEM_ACHIEVEMENTS.map((a) => a.id)).size, 98);
  const ids = SYSTEM_ACHIEVEMENTS.map((item, index) => {
    assert.match(item.id, /^[a-z]+(?:-[a-z]+)*$/);
    assert.equal(item.order, index + 1);
    assert.equal(item.tier, [19, 38, 58, 78, 98].findIndex(end => index < end) + 1);
    return item.id;
  });
  // Unlock rows persist these keys. This pin tolerates title edits and display reordering.
  assert.equal(
    createHash('sha256').update(ids.sort().join('\n')).digest('hex'),
    '6bd655dfa3e4a4b9e5884b8bcfe7e29408eed3f74b01966e60f35a077d89929d',
    '修改已发布的 ID 时必须同时处理玩家既有的解锁记录。',
  );
});

test('每个门槛都与可见条件一致，相同统计项按难度严格提高', () => {
  const latestThreshold = new Map();
  for (const a of SYSTEM_ACHIEVEMENTS) {
    const metric = REWARD_METRICS[a.metric];
    assert.ok(metric, a.id);
    assert.ok(Number.isSafeInteger(a.threshold) && a.threshold > 0, a.id);
    assert.equal(a.category, metric.category, a.id);
    assert.equal(
      a.condition,
      a.threshold === 1 ? metric.first : metric.condition.replace('{n}', String(a.threshold)),
      a.id,
    );
    assert.ok(!a.condition.includes('{'), a.id);
    assert.ok(
      a.threshold > (latestThreshold.get(a.metric) || 0),
      '重复或倒退的门槛：' + a.id,
    );
    latestThreshold.set(a.metric, a.threshold);
  }
  assert.equal(latestThreshold.size, Object.keys(REWARD_METRICS).length);
  assert.equal(new Set(SYSTEM_ACHIEVEMENTS.map((a) => a.category)).size, 8);
  assert.equal(SYSTEM_ACHIEVEMENTS[0].threshold, 1);
  assert.equal(SYSTEM_ACHIEVEMENTS.at(-1).metric, 'activeDays');
  assert.equal(SYSTEM_ACHIEVEMENTS.at(-1).threshold, 180);
  for (const tier of [1, 2, 3, 4, 5]) {
    const group = SYSTEM_ACHIEVEMENTS.filter((a) => a.tier === tier);
    assert.ok(
      new Set(group.map((a) => a.metric)).size >= 15,
      '同级需要多种达成路径',
    );
  }
  for (const metric of [
    'fullDays',
    'rereadBooks',
    'reviewedDecisions',
    'linkedOutings',
    'studyRestDays',
    'goalExcerptPractices',
  ]) {
    assert.ok(
      latestThreshold.has(metric),
      '缺少真实跨日期或跨模块条件：' + metric,
    );
  }
});

test('每张提示有独立名称、可用图标和短句，隐藏事件不含健康变动或领取门槛', () => {
  assert.equal(HIDDEN_EVENTS.length, 8);
  const entries = [...SYSTEM_ACHIEVEMENTS, ...HIDDEN_EVENTS];
  for (const field of ['id', 'title', 'message'])
    assert.equal(
      new Set(entries.map((a) => a[field])).size,
      entries.length,
      field,
    );
  for (const entry of entries) {
    assert.ok(pixelIcons.has(entry.icon), entry.icon);
    assert.match(entry.title, /[\u3400-\u9fff]/);
    assert.match(entry.message, /[\u3400-\u9fff]/);
    assert.ok(entry.title.length <= 14 && entry.message.length <= 46, entry.id);
    assert.ok(Object.isFrozen(entry), entry.id);
  }
  for (const event of HIDDEN_EVENTS) {
    assert.deepEqual(Object.keys(event).sort(), [
      'actionLabel',
      'icon',
      'id',
      'message',
      'outcome',
      'title',
    ]);
    assert.ok(event.actionLabel.length > 0 && event.outcome.length > 0);
    assert.notEqual(event.outcome, event.message);
    assert.ok(!Object.hasOwn(event, 'metric'));
  }
});
