import test from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN_EVENTS } from '../shared/reward-catalog.js';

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
  'friends',
  'vehicle',
  'plane',
  'bell',
  'map',
  'ticket',
]);

test('每张提示有独立名称、可用图标和短句，隐藏事件不含健康变动或领取门槛', () => {
  assert.equal(HIDDEN_EVENTS.length, 8);
  const entries = HIDDEN_EVENTS;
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
