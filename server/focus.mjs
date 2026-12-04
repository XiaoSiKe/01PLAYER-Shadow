import { id, owned, problem } from './domain-common.mjs';
import { defaultFocusTitle } from '../shared/focus-command.js';

function current(db, owner, ms) {
  return (
    db
      .prepare(
        `SELECT f.id, f.title, f.started_ms AS startedAt, f.planned_end_ms AS endsAt,
      g.title AS goalTitle FROM focus_sessions f LEFT JOIN goals g ON g.owner_id=f.owner_id AND g.id=f.goal_id
      WHERE f.owner_id=? AND f.ended_ms IS NULL AND f.planned_end_ms>? ORDER BY f.started_ms DESC LIMIT 1`,
      )
      .get(owner, ms) ?? null
  );
}

export function focusSummary(db, owner, ms = Date.now()) {
  const { totalMs, count } = db
    .prepare(
      `
    SELECT coalesce(sum(coalesce(ended_ms,planned_end_ms)-started_ms),0) AS totalMs, count(*) AS count
    FROM focus_sessions WHERE owner_id=? AND coalesce(ended_ms,planned_end_ms)<=?`,
    )
    .get(owner, ms);
  const active = current(db, owner, ms);
  const recent = db
    .prepare(
      `
    WITH recent AS (
      SELECT f.id, f.title, f.goal_id, coalesce(f.ended_ms,f.planned_end_ms) AS endedAt,
        coalesce(f.ended_ms,f.planned_end_ms)-f.started_ms AS durationMs,
        coalesce(f.ended_ms,f.planned_end_ms)=f.planned_end_ms AS completed
      FROM focus_sessions f WHERE f.owner_id=? AND coalesce(f.ended_ms,f.planned_end_ms)<=?
      ORDER BY f.started_ms DESC, f.id LIMIT 5
    ), totals AS (
      SELECT title, sum(coalesce(ended_ms,planned_end_ms)-started_ms) AS titleTotalMs
      FROM focus_sessions WHERE owner_id=? AND title IN (SELECT title FROM recent)
        AND coalesce(ended_ms,planned_end_ms)<=? GROUP BY title
    )
    SELECT r.id,r.title,r.endedAt,r.durationMs,r.completed,g.title AS goalTitle,t.titleTotalMs
    FROM recent r JOIN totals t ON t.title=r.title LEFT JOIN goals g ON g.owner_id=? AND g.id=r.goal_id
    ORDER BY r.endedAt DESC,r.id`,
    )
    .all(owner, ms, owner, ms, owner);
  return {
    active,
    totalMs,
    count,
    latest: recent[0] ?? null,
    recent,
    ...(active && { serverNow: ms }),
  };
}

// The command transaction serializes simultaneous starts and records retry receipts.
export function focusAction(db, owner, action, body, ms) {
  if (action === 'focus.start') {
    if (
      !Number.isInteger(body.minutes) ||
      body.minutes < 1 ||
      body.minutes > 1440
    )
      problem(400, '专注时长须为 1 至 1440 之间的整分钟。');
    if (current(db, owner, ms)) problem(409, '已有一场专注正在进行。');
    const goal = owned(db, owner, 'goals', body.goalId);
    // Older clients only sent the selected duration and an optional goal.
    const title =
      body.title === undefined
        ? goal?.title?.slice(0, 120) || defaultFocusTitle
        : body.title;
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120)
      problem(400, '请填写 1 至 120 字的专注事项。');
    const key = id();
    db.prepare(
      `INSERT INTO focus_sessions(id,owner_id,goal_id,started_ms,planned_end_ms,title)
      VALUES(?,?,?,?,?,?)`,
    ).run(
      key,
      owner,
      goal?.id ?? null,
      ms,
      ms + body.minutes * 60000,
      title.trim(),
    );
    return { id: key };
  }
  const row = owned(db, owner, 'focus_sessions', body.id);
  if (!row) problem(404, '没有找到这场专注。');
  db.prepare(
    'UPDATE focus_sessions SET ended_ms=? WHERE owner_id=? AND id=? AND ended_ms IS NULL',
  ).run(
    Math.min(row.planned_end_ms, Math.max(row.started_ms, ms)),
    owner,
    row.id,
  );
  return { id: row.id };
}
