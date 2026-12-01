import { randomUUID } from 'node:crypto';
import { SYSTEM_ACHIEVEMENTS, HIDDEN_EVENTS } from '../shared/reward-catalog.js';
import { problem } from './domain-common.mjs';
import { chapterCard, nextSurvivalChapter, selfSavior } from './survival.mjs';

const eventById = new Map(HIDDEN_EVENTS.map((item) => [item.id, item]));
const DAY = 86_400_000;
const LEASE = 120_000;

// Facts are resolved to their currently visible canonical activity. A domain
// entry attached to merged evidence still counts, but never twice per root.
const metricQuery = `
WITH
days AS MATERIALIZED (
  SELECT local_date,count(DISTINCT kind) AS kinds,max(kind='workout') AS workout,
    max(kind IN ('rest','sleep')) AS resting
  FROM activities WHERE owner_id=$owner AND deleted_at IS NULL AND merged_into IS NULL GROUP BY local_date
),
facts AS NOT MATERIALIZED (
  SELECT a.id AS input_id,root.id,root.kind,root.local_date,root.outing_id,i.notes,
    json_extract(i.corrections,'$.notes') AS corrected_notes
  FROM activity_inputs i JOIN activities a ON a.id=i.activity_id
  JOIN activities root ON root.id=COALESCE(a.merged_into,a.id)
  WHERE i.owner_id=$owner AND i.withdrawn_at IS NULL AND root.owner_id=$owner
    AND root.deleted_at IS NULL AND root.merged_into IS NULL
),
reading AS (
  SELECT f.id,f.local_date,f.outing_id,e.book_id FROM reading_entries e JOIN facts f ON f.input_id=e.activity_id
  WHERE e.owner_id=$owner
),
reviews AS (
  SELECT f.id,f.local_date,e.practice_id,COALESCE(f.corrected_notes,f.notes) AS evidence,
    p.excerpt_id,p.course_id,p.goal_id
  FROM practice_reviews e JOIN facts f ON f.input_id=e.activity_id JOIN practices p ON p.id=e.practice_id
  WHERE e.owner_id=$owner
),
trips AS (
  SELECT f.id,f.outing_id,e.course_id,e.mode FROM trip_entries e JOIN facts f ON f.input_id=e.activity_id
  WHERE e.owner_id=$owner
),
reflection AS (
  SELECT r.local_date,r.plan_confirmed,r.review_confirmed FROM reflections r JOIN facts f ON f.input_id=r.activity_id
  WHERE r.owner_id=$owner
),
decision AS (
  SELECT d.options,d.choice,d.result FROM decisions d
  WHERE d.owner_id=$owner AND (d.activity_id IS NULL OR EXISTS(SELECT 1 FROM facts f WHERE f.input_id=d.activity_id))
),
journal AS MATERIALIZED (
  SELECT f.local_date,j.kind FROM journals j JOIN facts f ON f.input_id=j.activity_id WHERE j.owner_id=$owner
)
SELECT
  (SELECT count(*) FROM days) AS activeDays,
  (SELECT count(DISTINCT strftime('%G-%V',local_date)) FROM days) AS activeWeeks,
  (SELECT count(DISTINCT substr(local_date,1,7)) FROM days) AS activeMonths,
  (SELECT count(*) FROM days WHERE kinds>=3) AS variedDays,
  (SELECT count(*) FROM goals WHERE owner_id=$owner) AS goals,
  (SELECT count(*) FROM goals WHERE owner_id=$owner AND status='done') AS finishedGoals,
  (SELECT count(*) FROM active_tasks WHERE owner_id=$owner AND goal_id IS NOT NULL AND
    (status='done' OR practice_id IN (SELECT practice_id FROM reviews))) AS goalTasks,
  (SELECT count(DISTINCT local_date) FROM reflection) AS reflections,
  (SELECT count(DISTINCT local_date) FROM reflection WHERE plan_confirmed AND review_confirmed) AS fullDays,
  (SELECT count(*) FROM decision WHERE trim(choice)<>'' AND json_array_length(options)>=2) AS decisionsWithOptions,
  (SELECT count(*) FROM decision WHERE trim(choice)<>'' AND trim(result)<>'') AS reviewedDecisions,
  (SELECT count(*) FROM books WHERE owner_id=$owner) AS books,
  (SELECT count(*) FROM books WHERE owner_id=$owner AND status='finished') AS finishedBooks,
  (SELECT count(DISTINCT local_date) FROM reading) AS readingDays,
  (SELECT count(*) FROM (SELECT book_id FROM reading GROUP BY book_id HAVING count(DISTINCT local_date)>=2)) AS rereadBooks,
  (SELECT count(*) FROM excerpts WHERE owner_id=$owner AND trim(note)<>'') AS annotatedExcerpts,
  (SELECT count(*) FROM excerpts WHERE owner_id=$owner AND goal_id IS NOT NULL) AS goalExcerpts,
  (SELECT count(*) FROM skills WHERE owner_id=$owner) AS skills,
  (SELECT count(DISTINCT local_date) FROM reviews) AS practiceDays,
  (SELECT count(DISTINCT id) FROM reviews WHERE trim(evidence)<>'') AS evidenceReviews,
  (SELECT count(DISTINCT practice_id) FROM reviews WHERE excerpt_id IS NOT NULL) AS excerptPractices,
  (SELECT count(DISTINCT practice_id) FROM reviews WHERE course_id IS NOT NULL) AS coursePractices,
  (SELECT count(DISTINCT f.local_date) FROM health_observations h JOIN facts f ON f.input_id=h.activity_id
    WHERE h.owner_id=$owner AND f.kind='health') AS healthDays,
  (SELECT count(*) FROM days WHERE resting) AS restDays,
  (SELECT count(*) FROM days WHERE workout) AS workoutDays,
  (SELECT count(DISTINCT trim(location)) FROM courses WHERE owner_id=$owner AND cancelled=0 AND trim(location)<>'') AS courseRooms,
  (SELECT count(*) FROM vehicles WHERE owner_id=$owner) AS vehicles,
  (SELECT count(DISTINCT id) FROM trips WHERE course_id IS NOT NULL) AS courseTrips,
  (SELECT count(DISTINCT trim(mode)) FROM trips WHERE trim(mode)<>'') AS tripModes,
  (SELECT count(DISTINCT local_date) FROM journal) AS journalDays,
  (SELECT count(DISTINCT trim(kind)) FROM journal WHERE trim(kind)<>'') AS journalKinds,
  (SELECT count(*) FROM relationships WHERE kind='friend' AND status='accepted' AND $owner IN (requester,recipient)) AS friends,
  (SELECT count(*) FROM shared_items WHERE kind='goal' AND status='accepted' AND $owner IN (requester,recipient)) AS sharedGoals,
  (SELECT count(*) FROM (SELECT local_date FROM reading INTERSECT SELECT local_date FROM reflection)) AS readingReflectionDays,
  (SELECT count(*) FROM (SELECT local_date FROM reviews INTERSECT SELECT local_date FROM days WHERE resting)) AS studyRestDays,
  (SELECT count(*) FROM (SELECT outing_id FROM trips WHERE trim(outing_id)<>'' INTERSECT SELECT outing_id FROM reading)) AS linkedOutings,
  (SELECT count(DISTINCT r.practice_id) FROM reviews r JOIN excerpts e ON e.id=r.excerpt_id
    WHERE r.goal_id IS NOT NULL AND e.goal_id=r.goal_id AND e.owner_id=$owner) AS goalExcerptPractices
`;

const queries = new WeakMap();
export function rewardMetrics(db, owner) {
  if (!queries.has(db)) queries.set(db, db.prepare(metricQuery));
  return queries.get(db).get({ owner });
}

export function markRewards(db, owner) {
  db.prepare('INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(?)').run(owner);
}

export function flushRewards(db) {
  const dirty = db.prepare('SELECT owner_id,historical FROM reward_dirty').all();
  if (!dirty.length) return;
  const stamp = new Date().toISOString();
  const progress = db.prepare(
    `INSERT INTO reward_progress VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET metrics=excluded.metrics`,
  );
  const unlock = db.prepare(
    'INSERT OR IGNORE INTO reward_unlocks(owner_id,achievement_id,unlocked_at,notify) VALUES(?,?,?,?)',
  );
  for (const { owner_id: owner, historical } of dirty) {
    const metrics = rewardMetrics(db, owner);
    progress.run(owner, JSON.stringify(metrics));
    for (const item of SYSTEM_ACHIEVEMENTS) {
      if (!Number.isFinite(metrics[item.metric])) throw Error('成就缺少统计条件：' + item.metric);
      if (metrics[item.metric] >= item.threshold)
        unlock.run(owner, item.id, stamp, historical ? 0 : 1);
    }
  }
  db.exec('DELETE FROM reward_dirty');
}

export function achievementView(db, owner, { sparse = false } = {}) {
  const row = db.prepare('SELECT metrics FROM reward_progress WHERE owner_id=?').get(owner);
  const metrics = JSON.parse(row?.metrics || '{}');
  const unlocked = new Map(
    db
      .prepare('SELECT achievement_id,unlocked_at FROM reward_unlocks WHERE owner_id=?')
      .all(owner)
      .map((r) => [r.achievement_id, r.unlocked_at]),
  );
  const cards = [];
  for (const item of SYSTEM_ACHIEVEMENTS) {
    const progress = Math.min(metrics[item.metric] || 0, item.threshold);
    const unlockedAt = unlocked.get(item.id) ?? null;
    if (sparse && !progress && !unlockedAt) continue;
    const state = { id: item.id, progress, unlocked: unlockedAt !== null, unlockedAt };
    cards.push(sparse ? state : { ...item, ...state });
  }
  if (unlocked.has(selfSavior.id))
    cards.push({ ...selfSavior, unlocked: true, unlockedAt: unlocked.get(selfSavior.id) });
  return cards;
}

function describeDelivery(db, owner, row) {
  if (!row || row.acknowledged_at) return null;
  if (row.kind === 'event') {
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
  const ids = new Map(
    db
      .prepare(
        'SELECT achievement_id,unlocked_at FROM reward_unlocks WHERE owner_id=? AND delivery_id=?',
      )
      .all(owner, row.id)
      .map((r) => [r.achievement_id, r.unlocked_at]),
  );
  const items = [selfSavior, ...SYSTEM_ACHIEVEMENTS].filter((x) => ids.has(x.id)).map((x) => ({
    id: x.id,
    title: x.title,
    description: x.message,
    icon: x.icon,
    ...(x.hidden ? { hidden: true } : {}),
    unlockedAt: ids.get(x.id),
  }));
  const first = items[0];
  if (!first) return null;
  return {
    id: row.id,
    kind: 'achievement',
    itemId: first.id,
    title: first.title,
    description: first.description,
    icon: first.icon,
    createdAt: row.created_at,
    items,
  };
}

function localDay(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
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
  const existing = db
    .prepare(
      `SELECT * FROM reward_deliveries WHERE owner_id=? AND kind='achievement'
    AND acknowledged_at IS NULL ORDER BY created_at,id LIMIT 1`,
    )
    .get(owner);
  if (existing) {
    if (existing.claim_until_ms > ms) return null;
    db.prepare('UPDATE reward_deliveries SET claim_key=?,claim_until_ms=? WHERE id=?').run(
      key,
      ms + LEASE,
      existing.id,
    );
    return existing.id;
  }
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
  const waiting = db
    .prepare(
      'SELECT 1 FROM reward_unlocks WHERE owner_id=? AND notify=1 AND delivery_id IS NULL LIMIT 1',
    )
    .get(owner);
  if (!chapter && db.prepare(`SELECT 1 FROM reward_deliveries WHERE owner_id=? AND kind='event'
    AND event_id IN ('survival-1','survival-2','survival-3') AND created_at>=? LIMIT 1`)
    .get(owner, new Date(ms - 15 * 60000).toISOString())
    && !db.prepare('SELECT 1 FROM reward_unlocks WHERE owner_id=? AND achievement_id=? AND notify=1 AND delivery_id IS NULL')
      .get(owner, selfSavior.id)) return null;
  const recentAchievement =
    !waiting &&
    interactive &&
    db
      .prepare(
        `SELECT 1 FROM reward_deliveries WHERE owner_id=? AND kind='achievement' AND created_at>=? LIMIT 1`,
      )
      .get(owner, new Date(ms - 15 * 60000).toISOString());
  const eventId = chapter?.eventId ??
    (!waiting && interactive && !recentAchievement ? drawEvent(db, owner, tz, ms, random) : null);
  if (!waiting && !eventId) return null;
  const id = randomUUID(),
    stamp = new Date(ms).toISOString();
  db.prepare(
    `INSERT INTO reward_deliveries(id,owner_id,kind,event_id,created_at,claim_key,claim_until_ms,stage_reason)
    VALUES(?,?,?,?,?,?,?,?)`,
  ).run(id, owner, eventId ? 'event' : 'achievement', eventId, stamp, key, ms + LEASE, chapter?.reason ?? null);
  if (!eventId)
    db.prepare(
      'UPDATE reward_unlocks SET delivery_id=? WHERE owner_id=? AND notify=1 AND delivery_id IS NULL',
    ).run(id, owner);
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
          `SELECT * FROM reward_deliveries WHERE id=? AND owner_id=? AND claim_key=?
      AND acknowledged_at IS NULL AND claim_until_ms>?`,
        )
        .get(deliveryId, owner, key, ms);
    const result = { notice: describeDelivery(db, owner, delivery) };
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
    .prepare('SELECT id FROM reward_deliveries WHERE owner_id=? AND id=?')
    .get(owner, id);
  if (!row) problem(404, '通知不存在。');
  db.prepare(
    'UPDATE reward_deliveries SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE owner_id=? AND id=?',
  ).run(new Date().toISOString(), owner, id);
  return { ok: true };
}
