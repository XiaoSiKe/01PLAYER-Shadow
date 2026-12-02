import { randomUUID } from 'node:crypto';
import { HIDDEN_EVENTS } from '../shared/reward-catalog.js';
import { localDay, problem } from './domain-common.mjs';
import { chapterCard, nextSurvivalChapter } from './survival.mjs';

const eventById = new Map(HIDDEN_EVENTS.map((item) => [item.id, item]));
const DAY = 86_400_000;
const LEASE = 120_000;

function describeDelivery(row) {
  if (!row) return null;
  const chapter = chapterCard(row.event_id, row.stage_reason);
  if (chapter) return { id: row.id, createdAt: row.created_at, ...chapter };
  const item = eventById.get(row.event_id);
  if (!item) return null;
  return {
    id: row.id,
    kind: 'event',
    itemId: item.id,
    title: item.title,
    description: item.message,
    icon: item.icon,
    actionLabel: item.actionLabel,
    outcome: item.outcome,
    createdAt: row.created_at,
  };
}

function drawEvent(db, owner, tz, ms, random) {
  const gate = db
    .prepare(
      'SELECT last_draw_ms,last_draw_day,last_event_ms FROM reward_schedule WHERE owner_id=?',
    )
    .get(owner);
  const today = localDay(ms, tz);
  if (
    gate &&
    (gate.last_draw_day === today ||
      (gate.last_draw_ms != null && ms - gate.last_draw_ms < 20 * 3600000) ||
      (gate.last_event_ms != null && ms - gate.last_event_ms < 3 * DAY))
  )
    return null;
  db.prepare(
    `INSERT INTO reward_schedule(owner_id,last_draw_ms,last_draw_day) VALUES(?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET last_draw_ms=excluded.last_draw_ms,last_draw_day=excluded.last_draw_day`,
  ).run(owner, ms, today);
  if (random() >= 0.2) return null;
  const history = db
    .prepare(
      `SELECT event_id,COUNT(*) AS draws,MAX(created_at) AS latest FROM reward_deliveries
    WHERE owner_id=? AND kind='event' AND event_id NOT LIKE 'survival-%' GROUP BY event_id ORDER BY latest DESC`,
    )
    .all(owner);
  const counts = new Map(history.map((r) => [r.event_id, r.draws]));
  const minimum = Math.min(...HIDDEN_EVENTS.map((e) => counts.get(e.id) || 0));
  const leastSeen = HIDDEN_EVENTS.filter((e) => (counts.get(e.id) || 0) === minimum);
  // Begin another round after the complete deck is seen; never follow the last
  // encounter in one round with the same card in the next.
  const pool =
    leastSeen.length > 1 ? leastSeen.filter((e) => e.id !== history[0]?.event_id) : leastSeen;
  const event = pool[Math.floor(random() * pool.length)];
  db.prepare('UPDATE reward_schedule SET last_event_ms=? WHERE owner_id=?').run(ms, owner);
  return event.id;
}
function claim(db, owner, tz, interactive, key, ms, random) {
  // Do not hand different devices competing overlays while one is on screen.
  const eventOnScreen = db
    .prepare(
      `SELECT 1 FROM reward_deliveries WHERE owner_id=? AND kind='event'
    AND acknowledged_at IS NULL AND claim_until_ms>? LIMIT 1`,
    )
    .get(owner, ms);
  if (eventOnScreen) return null;
  const chapter = nextSurvivalChapter(db, owner, tz, ms);
  if (chapter?.retryId) {
    db.prepare('UPDATE reward_deliveries SET claim_key=?,claim_until_ms=?,stage_reason=? WHERE id=? AND owner_id=?')
      .run(key, ms + LEASE, chapter.reason, chapter.retryId, owner);
    return chapter.retryId;
  }
  if (!chapter && db.prepare(`SELECT 1 FROM reward_deliveries WHERE owner_id=? AND kind='event'
    AND event_id IN ('survival-1','survival-2','survival-3') AND created_at>=? LIMIT 1`)
    .get(owner, new Date(ms - 15 * 60000).toISOString())) return null;
  const eventId = chapter?.eventId ?? (interactive ? drawEvent(db, owner, tz, ms, random) : null);
  if (!eventId) return null;
  const id = randomUUID(),
    stamp = new Date(ms).toISOString();
  db.prepare(
    `INSERT INTO reward_deliveries(id,owner_id,kind,event_id,created_at,claim_key,claim_until_ms,stage_reason)
    VALUES(?,?,'event',?,?,?,?,?)`,
  ).run(id, owner, eventId, stamp, key, ms + LEASE, chapter?.reason ?? null);
  return id;
}

export function rewardPulse(db, owner, key, body, { now = Date.now, random = Math.random } = {}) {
  if (typeof key !== 'string' || !key.trim() || key.length > 160) problem(400, '操作编号无效。');
  if (body.interactive !== undefined && typeof body.interactive !== 'boolean')
    problem(400, '交互标志无效。');
  const interactive = body.interactive === true ? 1 : 0,
    ms = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const player = db.prepare('SELECT timezone FROM players WHERE id=?').get(owner);
    if (!player) {
      db.exec('COMMIT');
      return { notice: null };
    }
    db.prepare('DELETE FROM reward_pulses WHERE created_ms<?').run(ms - 2 * DAY);
    const prior = db
      .prepare('SELECT * FROM reward_pulses WHERE owner_id=? AND request_key=?')
      .get(owner, key);
    if (prior && prior.interactive !== interactive)
      problem(409, '同一个操作编号不能用于不同内容。');
    const deliveryId = prior
      ? prior.delivery_id
      : claim(db, owner, player.timezone, interactive, key, ms, random);
    if (!prior)
      db.prepare('INSERT INTO reward_pulses VALUES(?,?,?,?,?)').run(
        owner,
        key,
        interactive,
        ms,
        deliveryId,
      );
    // A stale retry cannot reopen an acknowledged or re-leased notification.
    const delivery =
      deliveryId &&
      db
        .prepare(
          `SELECT * FROM reward_deliveries WHERE id=? AND owner_id=? AND kind='event' AND claim_key=?
      AND acknowledged_at IS NULL AND claim_until_ms>?`,
        )
        .get(deliveryId, owner, key, ms);
    const result = { notice: describeDelivery(delivery) };
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function acknowledgeReward(db, owner, id) {
  if (typeof id !== 'string' || !id || id.length > 160) problem(400, '通知编号无效。');
  const row = db
    .prepare("SELECT id FROM reward_deliveries WHERE owner_id=? AND id=? AND kind='event'")
    .get(owner, id);
  if (!row) problem(404, '通知不存在。');
  db.prepare(
    'UPDATE reward_deliveries SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE owner_id=? AND id=?',
  ).run(new Date().toISOString(), owner, id);
  return { ok: true };
}
