import { createHash } from 'node:crypto';
import { problem } from './domain-common.mjs';
import { healthMetrics } from './health-input.mjs';

// One lookup for all effective rule inputs, including old baselines. The root
// overrides child sources, then Hevy API overrides CSV. This follows combined().
function ruleInputs(db, owner, ids) {
  const values = new Map();
  if (!ids.size) return values;
  const rows = db
    .prepare(
      `
    WITH requested(id) AS MATERIALIZED (SELECT value FROM json_each(?)),
      members(root_id,id) AS (
        SELECT id,id FROM requested UNION ALL
        SELECT r.id,a.id FROM requested r CROSS JOIN activities a INDEXED BY activity_merge_group
        WHERE a.owner_id=? AND a.merged_into=r.id
      )
    SELECT m.root_id,j.key,j.value
    FROM members m CROSS JOIN activity_inputs i
    LEFT JOIN activity_sources s ON s.owner_id=i.owner_id AND s.activity_id=i.activity_id
    CROSS JOIN json_each(CASE WHEN i.withdrawn_at IS NOT NULL THEN json_extract(i.corrections,'$.details')
      ELSE COALESCE(json_extract(i.corrections,'$.details'),i.details) END) j
    WHERE j.key IN ('life','energy','satiety','recovery','satietyGain','energyCost','energyGain','recoveryGain')
      AND i.owner_id=? AND i.activity_id=m.id
      AND (i.details<>'{}' OR i.corrections<>'{}')
      AND (i.withdrawn_at IS NULL OR
      (m.id=m.root_id AND json_type(i.corrections,'$.details')='object'))
    ORDER BY m.root_id,(m.id=m.root_id),
      CASE s.provider WHEN 'hevy-api' THEN 0 WHEN 'hevy-csv' THEN 1 ELSE 2 END DESC,m.id DESC`,
    )
    .iterate(JSON.stringify([...ids]), owner, owner);
  for (const row of rows) {
    if (!values.has(row.root_id)) values.set(row.root_id, {});
    values.get(row.root_id)[row.key] = row.value;
  }
  return values;
}

function adjustment(metric, ev, details) {
  let delta, reason;
  if (metric === 'satiety') {
    delta = details.satietyGain ?? 12;
    reason =
      details.satietyGain != null ? '本餐自定饱食度调整' : '一次已记录餐食预计增加 12 点饱食度';
  } else if (ev.kind === 'workout' || ev.kind === 'ride' || ev.kind === 'run') {
    delta = -(
      details.energyCost ??
      (ev.duration_minutes != null ? Math.min(25, Math.round(ev.duration_minutes / 5)) : 0)
    );
    reason =
      details.energyCost != null
        ? '本次自定预计消耗'
        : '每 5 分钟运动预计消耗 1 点，单次最多 25 点';
  } else {
    const key = metric === 'recovery' ? 'recoveryGain' : 'energyGain';
    delta =
      details[key] ??
      (ev.duration_minutes != null ? Math.min(20, Math.round(ev.duration_minutes / 30)) : 0);
    reason =
      details[key] != null
        ? '本次自定恢复调整'
        : '每 30 分钟已记录睡眠或休息预计恢复 1 点，单次最多 20 点';
  }
  return { delta, reason };
}

export function healthStates(db, owner, { summary = false, evidence, metric = evidence?.metric, window } = {}) {
  const roots = db
    .prepare(
      `
    SELECT metric,id,local_date,started_at,version FROM (
      SELECT h.metric,a.id,a.local_date,a.started_at,a.version,row_number() OVER (
        -- Local sort_time is second-precision. Prefer the later observed millisecond over import order.
        PARTITION BY h.metric ORDER BY a.local_date DESC,a.sort_time DESC,
          COALESCE(substr(a.started_at,21,3),'000') DESC,a.created_at DESC,a.id DESC
      ) AS rank FROM health_observations h
      JOIN activity_inputs i ON i.activity_id=h.activity_id JOIN activities p ON p.id=h.activity_id
      JOIN activities a ON a.id=COALESCE(p.merged_into,p.id)
      WHERE h.owner_id=? ${metric ? 'AND h.metric=?' : ''}
        ${window ? 'AND a.local_date BETWEEN ? AND ? AND (a.started_at IS NULL OR a.started_at<=?)' : ''}
        AND a.deleted_at IS NULL AND (i.withdrawn_at IS NULL OR
        (p.id=a.id AND json_type(i.corrections,'$.details.'||h.metric) IN ('integer','real')))
    ) WHERE rank=1`,
    )
    .all(owner, ...(metric ? [metric] : []), ...(window ? [window.from, window.today, window.asOf] : []));
  if (!roots.length) return [];
  const byMetric = new Map(roots.map((r) => [r.metric, r]));
  const kindsByMetric = {
    satiety: ['meal'],
    recovery: ['sleep', 'rest'],
    energy: ['workout', 'ride', 'run', 'rest', 'sleep'],
  };
  const queries = new Map(),
    ids = new Set(roots.map((r) => r.id));
  for (const root of roots) {
    const kinds = kindsByMetric[root.metric];
    if (!kinds) continue;
    const placeholders = kinds.map(() => '?').join(',');
    const events = db
      .prepare(
        `SELECT id,kind,local_date,started_at,duration_minutes,version FROM activities
       WHERE owner_id=? AND kind IN (${placeholders}) AND deleted_at IS NULL AND merged_into IS NULL AND id<>?
       AND local_date>=? AND (local_date>? OR (started_at IS NOT NULL AND started_at>?))
       ORDER BY local_date,sort_time,id`,
      )
      .all(owner, ...kinds, root.id, root.local_date, root.local_date, root.started_at);
    for (const event of events) ids.add(event.id);
    queries.set(root.metric, events);
  }
  const effective = ruleInputs(db, owner, ids),
    states = [];
  for (const metric of healthMetrics) {
    const root = byMetric.get(metric);
    const baseline = root && effective.get(root.id)?.[metric];
    if (!Number.isFinite(baseline)) continue;
    const at = root.started_at || root.local_date;
    const result = { metric, value: baseline, at, source: 'self' };
    if (!summary) {
      Object.assign(result, {
        activityId: root.id,
        reason: '玩家自评',
        baseline: { activityId: root.id, value: baseline },
        changes: [],
      });
    }
    if (evidence) {
      Object.assign(result.baseline, { at, source: 'self' });
      evidence.addVersion(root);
    }
    for (const ev of queries.get(metric) || []) {
      const { delta, reason } = adjustment(metric, ev, effective.get(ev.id) || {});
      if (!delta) continue;
      const previous = result.value;
      result.value = Math.max(0, Math.min(100, previous + delta));
      result.at = ev.started_at || ev.local_date;
      result.source = 'rule';
      if (summary) continue;
      result.activityId = ev.id;
      result.reason = reason;
      const actualDelta = result.value - previous;
      if (evidence) evidence.addChange(ev, result.at, actualDelta, reason);
      else result.changes.push({ activityId: ev.id, delta: actualDelta, reason });
    }
    states.push(result);
  }
  return states;
}

function decodeEvidenceCursor(cursor, metric) {
  if (cursor == null) return null;
  try {
    if (typeof cursor !== 'string' || cursor.length > 400) throw Error();
    const parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !Array.isArray(parts) ||
      parts.length !== 3 ||
      parts[0] !== metric ||
      !Number.isSafeInteger(parts[1]) ||
      parts[1] < 1 ||
      typeof parts[2] !== 'string' ||
      !/^[a-f0-9]{64}$/.test(parts[2])
    )
      throw Error();
    return { before: parts[1], signature: parts[2] };
  } catch {
    problem(400, '健康依据页码无效。');
  }
}

// Fold all eligible changes in chronological order to apply the cap after
// each event. Retain only the requested window, newest first in the response.
function evidencePage(db, owner, metric, cursor, limit) {
  const digest = createHash('sha256').update(JSON.stringify([owner, metric]));
  const addVersion = (row) => digest.update(JSON.stringify([row.id, row.version]));
  const slots = [];
  let totalChanges = 0,
    eligible = 0;
  const [found] = healthStates(db, owner, {
    evidence: {
      metric,
      addVersion,
      addChange(row, at, delta, reason) {
        addVersion(row);
        if (!cursor || totalChanges < cursor.before) {
          slots[eligible % limit] = { activityId: row.id, delta, reason, at, source: 'rule' };
          eligible++;
        }
        totalChanges++;
      },
    },
  });
  const signature = digest.digest('hex');
  if (cursor && (cursor.signature !== signature || cursor.before > totalChanges))
    problem(409, '健康记录已更新，请重新读取依据。');
  const state = found || {
    metric,
    value: null,
    source: null,
    at: null,
    reason: null,
    activityId: null,
    baseline: null,
  };
  const changes = Array.from({ length: slots.length }, (_, i) => slots[(eligible - 1 - i) % limit]);
  const nextCursor =
    eligible > limit
      ? Buffer.from(JSON.stringify([metric, eligible - limit, signature])).toString('base64url')
      : null;
  return { ...state, changes, totalChanges, nextCursor };
}

export function healthEvidence(db, owner, { metric, cursor, limit = 20 } = {}) {
  if (!healthMetrics.includes(metric)) problem(400, '健康指标无效。');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    problem(400, '健康依据每页请取 1 至 100 条。');
  const position = decodeEvidenceCursor(cursor, metric);
  if (db.isTransaction) return evidencePage(db, owner, metric, position, limit);
  db.exec('BEGIN');
  try {
    const page = evidencePage(db, owner, metric, position, limit);
    db.exec('COMMIT');
    return page;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
