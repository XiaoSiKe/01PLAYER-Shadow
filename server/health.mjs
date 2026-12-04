import { markRewards, flushRewards } from './rewards.mjs';
import { checkSurvivalRecovery } from './survival.mjs';
import { healthStates } from './health-evidence.mjs';
import { randomUUID } from 'node:crypto';
import { instant, problem, zoneOf } from './domain-common.mjs';
import {
  healthMetrics,
  sourceHash,
  localTimestamp,
  normalizeActivityInput,
  normalizeExercises,
  parseHevyCsv,
  parseHevyWorkouts,
  sourceIdentifier,
} from './health-input.mjs';

const clock = () => new Date().toISOString();
const periods = {
  morning: '09',
  afternoon: '15',
  evening: '20',
  night: '22',
  noon: '12',
  凌晨: '03',
  早上: '09',
  上午: '09',
  中午: '12',
  下午: '15',
  晚上: '20',
  夜晚: '22',
};
function activity(db, owner, id) {
  if (typeof id !== 'string') problem(400, '缺少记录编号。');
  const r = db.prepare('SELECT * FROM activities WHERE owner_id=? AND id=?').get(owner, id);
  if (!r) problem(404, '找不到这条记录。');
  return r;
}
function checkVersion(row, v) {
  if (!Number.isInteger(v) || row.version !== v)
    throw Object.assign(new Error('记录已更新，请刷新后核对。'), {
      status: 409,
      current: { id: row.id, version: row.version },
    });
}
function sortTime(input) {
  return input.startedAt
    ? localTimestamp(input.startedAt, input.timezone).slice(11)
    : (periods[input.period] || '00') + ':00:00';
}
function saveObservations(db, owner, id, details) {
  db.prepare('DELETE FROM health_observations WHERE owner_id=? AND activity_id=?').run(owner, id);
  const insert = db.prepare('INSERT INTO health_observations VALUES(?,?,?,?)');
  for (const m of healthMetrics)
    if (Number.isFinite(details[m])) insert.run(owner, id, m, details[m]);
}
function saveInput(db, owner, id, i) {
  db.prepare(
    `INSERT INTO activity_inputs(owner_id,activity_id,title,local_date,timezone,period,started_at,ended_at,duration_minutes,notes,outing_id,details,tags)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(activity_id) DO UPDATE SET title=excluded.title,local_date=excluded.local_date,
    timezone=excluded.timezone,period=excluded.period,started_at=excluded.started_at,ended_at=excluded.ended_at,
    duration_minutes=excluded.duration_minutes,notes=excluded.notes,outing_id=excluded.outing_id,details=excluded.details,tags=excluded.tags,withdrawn_at=NULL`,
  ).run(
    owner,
    id,
    i.title,
    i.localDate,
    i.timezone,
    i.period,
    i.startedAt,
    i.endedAt,
    i.durationMinutes,
    i.notes,
    i.outingId,
    JSON.stringify(i.details),
    JSON.stringify(i.tags),
  );
  const overrides = JSON.parse(
    db.prepare('SELECT corrections FROM activity_inputs WHERE activity_id=?').get(id).corrections,
  );
  saveObservations(db, owner, id, overrides.details ?? i.details);
}
export function createActivity(db, owner, kind, i) {
  if (typeof kind !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(kind))
    problem(400, '记录类别无效。');
  const id = randomUUID(),
    now = clock();
  const elapsed = i.endedAt ? (Date.parse(i.endedAt) - Date.parse(i.startedAt)) / 60000 : null;
  const effectiveEnd =
    elapsed != null && Math.abs(elapsed - i.durationMinutes) > 0.01 ? null : i.endedAt;
  db.prepare(
    `INSERT INTO activities(id,owner_id,kind,title,local_date,period,timezone,started_at,ended_at,duration_minutes,notes,outing_id,sort_time,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    owner,
    kind,
    i.title,
    i.localDate,
    i.period,
    i.timezone,
    i.startedAt,
    effectiveEnd,
    i.durationMinutes,
    i.notes,
    i.outingId,
    sortTime(i),
    now,
    now,
  );
  saveInput(db, owner, id, i);
  return id;
}
function rawInput(r) {
  return {
    title: r.title,
    localDate: r.local_date,
    timezone: r.timezone,
    period: r.period,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationMinutes: r.duration_minutes,
    notes: r.notes,
    outingId: r.outing_id,
    details: JSON.parse(r.details),
    tags: JSON.parse(r.tags),
  };
}
function group(db, owner, id) {
  const inputs = db
    .prepare(
      `SELECT i.*,s.provider,s.external_id,s.account FROM activity_inputs i
    LEFT JOIN activity_sources s ON s.activity_id=i.activity_id AND s.owner_id=i.owner_id
    WHERE i.activity_id IN (SELECT ? UNION ALL SELECT id FROM activities INDEXED BY activity_merge_group WHERE owner_id=? AND merged_into=?)
    AND i.owner_id=? AND i.withdrawn_at IS NULL ORDER BY (i.activity_id=?) DESC,
    CASE s.provider WHEN 'hevy-api' THEN 0 WHEN 'hevy-csv' THEN 1 ELSE 2 END,i.activity_id`,
    )
    .all(id, owner, id, owner, id);
  if (inputs.length && inputs[0].activity_id !== id) {
    // The canonical ID survives an upstream withdrawal when another source
    // remains. Its user corrections still belong to that ID, not to the child.
    const root = db
      .prepare('SELECT corrections FROM activity_inputs WHERE owner_id=? AND activity_id=?')
      .get(owner, id);
    if (root && root.corrections !== '{}') inputs[0].rootCorrections = JSON.parse(root.corrections);
  }
  return inputs;
}
function exercises(db, owner, id) {
  const rows = db
    .prepare(
      `SELECT e.exercise_index,e.title,e.notes,e.superset_id,e.template_id,s.set_index,s.type,s.reps,s.weight_kg,s.distance_meters,s.duration_seconds,s.rpe
    FROM workout_exercises e LEFT JOIN workout_sets s USING(owner_id,activity_id,exercise_index)
    WHERE e.owner_id=? AND e.activity_id=? ORDER BY e.exercise_index,s.set_index`,
    )
    .all(owner, id);
  const list = [];
  for (const r of rows) {
    let ex = list.at(-1);
    if (!ex || ex.index !== r.exercise_index) {
      ex = {
        index: r.exercise_index,
        title: r.title,
        notes: r.notes,
        supersetId: r.superset_id,
        templateId: r.template_id,
        sets: [],
      };
      list.push(ex);
    }
    if (r.set_index != null)
      ex.sets.push({
        index: r.set_index,
        type: r.type,
        reps: r.reps,
        weightKg: r.weight_kg,
        distanceMeters: r.distance_meters,
        durationSeconds: r.duration_seconds,
        rpe: r.rpe,
      });
  }
  return list;
}
function combined(rows) {
  const ordered = rows.map((r) => ({ ...rawInput(r), ...JSON.parse(r.corrections) }));
  if (!ordered.length) return null;
  const override = rows[0].rootCorrections;
  if (override) ordered.unshift({ ...ordered[0], ...override });
  const primary = ordered[0];
  const value = {
    ...primary,
    details: Object.assign({}, ...ordered.map((i) => i.details).reverse()),
    tags: [...new Set(ordered.flatMap((i) => i.tags))],
  };
  const precise = ordered.find((i) => i.startedAt);
  if (!primary.startedAt && precise && primary.localDate === precise.localDate) {
    value.startedAt = precise.startedAt;
    value.endedAt = precise.endedAt;
    value.timezone = precise.timezone;
  }
  value.durationMinutes = ordered.find((i) => i.durationMinutes != null)?.durationMinutes ?? null;
  // A corrected active duration may differ from the elapsed source interval.
  // Keep both measurements in evidence and never count the longer interval as active time.
  if (
    value.startedAt &&
    value.endedAt &&
    value.durationMinutes != null &&
    Math.abs(
      (Date.parse(value.endedAt) - Date.parse(value.startedAt)) / 60000 - value.durationMinutes,
    ) > 0.01
  )
    value.endedAt = null;
  if (
    !value.notes &&
    !Object.hasOwn(override || {}, 'notes') &&
    !Object.hasOwn(JSON.parse(rows[0].corrections), 'notes')
  )
    value.notes = ordered.find((i) => i.notes)?.notes || '';
  return value;
}
function rebuild(db, owner, id) {
  const value = combined(group(db, owner, id));
  if (!value) {
    db.prepare(
      'UPDATE activities SET deleted_at=COALESCE(deleted_at,?),updated_at=?,version=version+1 WHERE id=? AND owner_id=?',
    ).run(clock(), clock(), id, owner);
    return;
  }
  db.prepare(
    `UPDATE activities SET title=?,local_date=?,period=?,timezone=?,started_at=?,ended_at=?,duration_minutes=?,notes=?,outing_id=?,sort_time=?,updated_at=?,version=version+1
    WHERE owner_id=? AND id=?`,
  ).run(
    value.title,
    value.localDate,
    value.period,
    value.timezone,
    value.startedAt,
    value.endedAt,
    value.durationMinutes,
    value.notes,
    value.outingId,
    sortTime(value),
    clock(),
    owner,
    id,
  );
}
function viewRow(db, owner, row) {
  const inputs = group(db, owner, row.id),
    value = combined(inputs);
  if (!value) return null;
  const sourceWithSets = inputs.find((i) =>
    db
      .prepare('SELECT 1 FROM workout_exercises WHERE owner_id=? AND activity_id=? LIMIT 1')
      .get(owner, i.activity_id),
  );
  const details = { ...value.details };
  if (sourceWithSets && !details.exercises)
    details.exercises = exercises(db, owner, sourceWithSets.activity_id);
  return {
    ...value,
    details,
    id: row.id,
    kind: row.kind,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sources: inputs.map((i) => ({
      provider: i.provider || 'manual',
      externalId: i.external_id || null,
      activityId: i.activity_id,
      title: i.title,
      localDate: i.local_date,
      period: i.period,
      startedAt: i.started_at,
      endedAt: i.ended_at,
      durationMinutes: i.duration_minutes,
      correctedFields: Object.keys(JSON.parse(i.corrections)),
    })),
    mergedIds: inputs.filter((i) => i.activity_id !== row.id).map((i) => i.activity_id),
  };
}
function writeExercises(db, owner, id, list) {
  db.prepare('DELETE FROM workout_exercises WHERE owner_id=? AND activity_id=?').run(owner, id);
  const writeEx = db.prepare('INSERT INTO workout_exercises VALUES(?,?,?,?,?,?,?)'),
    writeSet = db.prepare('INSERT INTO workout_sets VALUES(?,?,?,?,?,?,?,?,?,?)');
  for (const [index, ex] of list.entries()) {
    writeEx.run(owner, id, index, ex.title, ex.notes, ex.supersetId ?? null, ex.templateId ?? null);
    for (const s of ex.sets)
      writeSet.run(
        owner,
        id,
        index,
        s.index,
        s.type,
        s.reps,
        s.weightKg,
        s.distanceMeters,
        s.durationSeconds,
        s.rpe,
      );
  }
}
function isSeparated(db, owner, a, b) {
  const [x, y] = [a, b].sort();
  return db
    .prepare('SELECT 1 FROM activity_separations WHERE owner_id=? AND first_id=? AND second_id=?')
    .get(owner, x, y);
}
function keepSeparate(db, owner, a, b) {
  if (a === b) problem(400, '请选择两条不同的记录。');
  const [x, y] = [a, b].sort();
  db.prepare('INSERT OR IGNORE INTO activity_separations VALUES(?,?,?)').run(owner, x, y);
}
function merge(db, owner, keepId, mergeId, options = {}) {
  const left = activity(db, owner, keepId),
    right = activity(db, owner, mergeId);
  if (options.keepVersion != null) checkVersion(left, options.keepVersion);
  if (options.mergeVersion != null) checkVersion(right, options.mergeVersion);
  if (left.kind === 'run' && db.prepare(
    'SELECT 1 FROM run_sessions WHERE owner_id=? AND activity_id IN (?,?)',
  ).get(owner, left.id, right.id))
    problem(409, '设备记录的跑步按场次编号去重。');
  if (
    left.id === right.id ||
    left.kind !== right.kind ||
    left.merged_into ||
    right.merged_into ||
    left.deleted_at ||
    right.deleted_at
  )
    problem(409, '两条记录当前无法合并。');
  if (db.prepare('SELECT 1 FROM activities WHERE owner_id=? AND merged_into=?').get(owner, mergeId))
    problem(409, '请先拆开已有的合并，再合并到这条记录。');
  db.prepare(
    'UPDATE activities SET merged_into=?,version=version+1,updated_at=? WHERE owner_id=? AND id=?',
  ).run(keepId, clock(), owner, mergeId);
  rebuild(db, owner, keepId);
  return { id: keepId, mergeId, version: activity(db, owner, keepId).version };
}
function periodBand(i) {
  if (i.started_at) {
    const hour = Number(localTimestamp(i.started_at, i.timezone).slice(11, 13));
    return hour < 6
      ? 'night'
      : hour < 12
        ? 'morning'
        : hour < 14
          ? 'noon'
          : hour < 18
            ? 'afternoon'
            : 'evening';
  }
  const h = periods[i.period];
  return h === '09'
    ? 'morning'
    : h === '15'
      ? 'afternoon'
      : h === '12'
        ? 'noon'
        : h === '20' || h === '22'
          ? 'evening'
          : null;
}
const norm = (s) => s.normalize('NFKC').trim().toLowerCase();
function compatible(a, b) {
  if (a.started_at && b.started_at)
    return Math.abs(Date.parse(a.started_at) - Date.parse(b.started_at)) <= 60 * 60000;
  const x = periodBand(a),
    y = periodBand(b);
  return !x || !y || x === y;
}
function candidatesFor(db, owner, row, provider, account) {
  const others = db
    .prepare(
      `SELECT a.* FROM activities a WHERE a.owner_id=? AND a.kind='workout' AND a.local_date=? AND a.id<>?
    AND a.deleted_at IS NULL AND a.merged_into IS NULL`,
    )
    .all(owner, row.local_date, row.id)
    .filter((o) => compatible(o, row));
  if (!others.length) return [];
  const providers = db.prepare(`SELECT s.provider,s.account FROM activity_sources s
    WHERE owner_id=? AND activity_id IN (SELECT ? UNION ALL SELECT id FROM activities INDEXED BY activity_merge_group WHERE owner_id=? AND merged_into=?)`);
  const occupied = new Set(
    row.id ? providers.all(owner, row.id, owner, row.id).map((s) => s.provider) : [],
  );
  occupied.add(provider);
  return others.filter(
    (o) =>
      !isSeparated(db, owner, row.id, o.id) &&
      !providers
        .all(owner, o.id, owner, o.id)
        .some(
          (s) =>
            occupied.has(s.provider) ||
            (s.provider === 'hevy-api' && provider === 'hevy-api' && s.account !== account),
        ),
  );
}
function sourceMark(provider, account, external) {
  return sourceHash([provider, account, external]);
}
function fingerprint(w) {
  return sourceHash([w.input.startedAt, norm(w.input.title)]);
}
function tombstoned(db, owner, w, provider, account, { consume = false, unique = true } = {}) {
  const lookup = db.prepare('SELECT 1 FROM activity_tombstones WHERE owner_id=? AND fingerprint=?');
  const exact = sourceMark(provider, account, w.externalId);
  if (lookup.get(owner, exact)) return true;
  const cross = sourceMark('cross-to-' + provider, '', fingerprint(w));
  if (!unique || !lookup.get(owner, cross)) return false;
  if (consume) {
    // A shape can identify at most one counterpart on the other channel.
    // Future independent upstream IDs stay independent.
    db.prepare('DELETE FROM activity_tombstones WHERE owner_id=? AND fingerprint=?').run(
      owner,
      cross,
    );
    db.prepare('INSERT OR IGNORE INTO activity_tombstones VALUES(?,?)').run(owner, exact);
  }
  return true;
}
function trashedCounterparts(db, owner, provider) {
  // Build this lookup once per export, including evidence attached to a manual
  // root. A different ID from a channel already in the group is a new session.
  const rows = db
    .prepare(
      `
    WITH trash AS MATERIALIZED (
      SELECT id FROM activities WHERE owner_id=$owner AND user_deleted=1 AND merged_into IS NULL AND kind='workout'
    ), members(root_id,id) AS (
      SELECT id,id FROM trash UNION ALL SELECT t.id,a.id FROM trash t JOIN activities a
        ON a.owner_id=$owner AND a.merged_into=t.id
    ), sources AS (
      SELECT m.root_id,s.provider,i.title,i.started_at,
        max(s.provider=$provider) OVER (PARTITION BY m.root_id) AS has_channel,
        count(*) OVER (PARTITION BY m.root_id) AS source_count
      FROM members m JOIN activity_sources s ON s.activity_id=m.id AND s.owner_id=$owner
      JOIN activity_inputs i ON i.activity_id=m.id
    )
    SELECT root_id,title,started_at FROM sources WHERE has_channel=0 AND source_count=1 AND started_at IS NOT NULL
  `,
    )
    .all({ owner, provider });
  const roots = new Map();
  for (const row of rows) {
    const shape = fingerprint({ input: { startedAt: row.started_at, title: row.title } });
    if (!roots.has(shape)) roots.set(shape, row.root_id);
    else if (roots.get(shape) !== row.root_id) roots.set(shape, null);
  }
  return roots;
}
function previewOne(db, owner, w, unique, trash) {
  const known = db
    .prepare(
      "SELECT s.*,COALESCE(a.deleted_at,root.deleted_at) AS deleted_at FROM activity_sources s JOIN activities a ON a.id=s.activity_id LEFT JOIN activities root ON root.id=a.merged_into WHERE s.owner_id=? AND s.provider='hevy-csv' AND s.account='file' AND s.external_id=?",
    )
    .get(owner, w.externalId);
  const shape = {
    title: w.input.title,
    localDate: w.input.localDate,
    externalId: w.externalId,
    durationMinutes: w.input.durationMinutes,
    setCount: w.exercises.reduce((sum, e) => sum + e.sets.length, 0),
  };
  let status = 'new',
    options = [];
  if (tombstoned(db, owner, w, 'hevy-csv', 'file', { unique }) || known?.deleted_at)
    status = 'deleted';
  else if (known)
    status = known.content_hash === sourceHash([w.input, w.exercises]) ? 'existing' : 'updated';
  else {
    const row = {
      id: '',
      local_date: w.input.localDate,
      title: w.input.title,
      started_at: w.input.startedAt,
      timezone: w.input.timezone,
    };
    options = candidatesFor(db, owner, row, 'hevy-csv', 'file');
    const exact = options.filter(
      (o) => o.started_at === row.started_at && norm(o.title) === norm(row.title),
    );
    const fingerprintKey = fingerprint(w);
    if (unique && !exact.length && trash.get(fingerprintKey)) {
      status = 'deleted';
      options = [];
    } else if (exact.length === 1 && unique && !trash.has(fingerprintKey)) status = 'matched';
    else if (options.length) status = 'candidate';
  }
  return {
    ...shape,
    status,
    candidates: options.map((o) => ({ id: o.id, title: o.title, version: o.version })),
  };
}
function installBatch(db, owner, batches, provider, account, deletedIds = [], matches = []) {
  const result = {
    created: 0,
    updated: 0,
    skipped: 0,
    merged: 0,
    deleted: 0,
    count: batches.length,
  };
  if (!Array.isArray(matches)) problem(400, '训练匹配格式不正确。');
  const choices = new Map(),
    choicesUsed = new Set(),
    keys = new Set(batches.map((w) => w.externalId));
  for (const choice of matches) {
    if (
      !choice ||
      !keys.has(choice.externalId) ||
      choices.has(choice.externalId) ||
      choicesUsed.has(choice.keepId) ||
      !Number.isInteger(choice.keepVersion)
    )
      problem(400, '每场训练仅能选择一个当前候选。');
    choices.set(choice.externalId, choice);
    choicesUsed.add(choice.keepId);
  }
  const added = [],
    fingerprintCounts = new Map(),
    seenInputs = new Map();
  // When independent upstream IDs describe the same time and name, human
  // selection is required even if there is exactly one matching manual note.
  for (const w of batches) {
    const f = fingerprint(w);
    const ids = fingerprintCounts.get(f) || new Set();
    ids.add(w.externalId);
    fingerprintCounts.set(f, ids);
    const signature = sourceHash([w.input, w.exercises]);
    if (seenInputs.has(w.externalId) && seenInputs.get(w.externalId) !== signature)
      problem(409, '同一来源编号在本批次有不同内容，请重新获取数据。');
    seenInputs.set(w.externalId, signature);
  }
  if (deletedIds.some((id) => seenInputs.has(id)))
    problem(409, '同一训练同时出现在更新与撤回清单，请重新同步。');
  for (const w of new Map(batches.map((w) => [w.externalId, w])).values()) {
    if (
      tombstoned(db, owner, w, provider, account, {
        consume: true,
        unique: fingerprintCounts.get(fingerprint(w)).size === 1,
      })
    ) {
      result.skipped++;
      continue;
    }
    let digest = sourceHash([w.input, w.exercises]);
    const known = db
      .prepare(
        'SELECT * FROM activity_sources WHERE owner_id=? AND provider=? AND account=? AND external_id=?',
      )
      .get(owner, provider, account, w.externalId);
    if (known) {
      const row = activity(db, owner, known.activity_id);
      const origin = db
        .prepare('SELECT withdrawn_at,timezone FROM activity_inputs WHERE activity_id=?')
        .get(row.id);
      if (provider === 'hevy-api' && origin.timezone !== w.input.timezone) {
        w.input = {
          ...w.input,
          timezone: origin.timezone,
          localDate: localTimestamp(w.input.startedAt, origin.timezone).slice(0, 10),
        };
        digest = sourceHash([w.input, w.exercises]);
      }
      if (choices.has(w.externalId)) {
        const choice = choices.get(w.externalId);
        if (
          row.user_deleted ||
          row.deleted_at ||
          (row.merged_into && row.merged_into !== choice.keepId)
        )
          problem(409, '这场训练已被处理，请重新预览。');
        if (!row.merged_into)
          added.push({ id: row.id, externalId: w.externalId, shape: fingerprint(w) });
      }
      if (known.content_hash === digest && !origin.withdrawn_at) {
        result.skipped++;
        continue;
      }
      saveInput(db, owner, row.id, w.input);
      writeExercises(db, owner, row.id, w.exercises);
      db.prepare(
        'UPDATE activity_sources SET content_hash=? WHERE owner_id=? AND activity_id=?',
      ).run(digest, owner, row.id);
      if (origin.withdrawn_at)
        db.prepare(
          'UPDATE activities SET deleted_at=NULL WHERE id IN (?,?) AND user_deleted=0',
        ).run(row.id, row.merged_into);
      rebuild(db, owner, row.id);
      if (row.merged_into) rebuild(db, owner, row.merged_into);
      result.updated++;
      continue;
    }
    const id = createActivity(db, owner, 'workout', w.input);
    db.prepare('INSERT INTO activity_sources VALUES(?,?,?,?,?,?)').run(
      owner,
      id,
      provider,
      account,
      w.externalId,
      digest,
    );
    writeExercises(db, owner, id, w.exercises);
    added.push({ id, externalId: w.externalId, shape: fingerprint(w) });
    result.created++;
  }
  const trash = added.length ? trashedCounterparts(db, owner, provider) : new Map();
  for (const { id, externalId, shape } of added) {
    const row = activity(db, owner, id);
    const opts = candidatesFor(db, owner, row, provider, account);
    const choice = choices.get(externalId);
    if (choice) {
      if (!opts.some((o) => o.id === choice.keepId)) problem(409, '训练候选已变化，请重新预览。');
      merge(db, owner, choice.keepId, id, { keepVersion: choice.keepVersion });
      result.merged++;
      continue;
    }
    // Never infer a match across two distinct sessions seen in the same export.
    const exact = opts.filter(
      (o) => o.started_at === row.started_at && norm(o.title) === norm(row.title),
    );
    if (fingerprintCounts.get(shape).size !== 1) continue;
    if (trash.has(shape)) {
      const root = trash.get(shape);
      if (root && !exact.length) {
        // Keep the counterpart recoverable with the original, even if the
        // upstream checkpoint moves forward before the player restores it.
        db.prepare('UPDATE activities SET merged_into=? WHERE owner_id=? AND id=?').run(
          root,
          owner,
          id,
        );
        rebuild(db, owner, root);
        result.merged++;
      }
    } else if (exact.length === 1) {
      merge(db, owner, exact[0].id, id);
      result.merged++;
    }
  }
  for (const external of new Set(deletedIds)) {
    const externalId = sourceIdentifier(external, '训练编号');
    const s = db
      .prepare(
        'SELECT activity_id FROM activity_sources WHERE owner_id=? AND provider=? AND account=? AND external_id=?',
      )
      .get(owner, provider, account, externalId);
    if (!s) continue;
    const row = activity(db, owner, s.activity_id);
    const change = db
      .prepare(
        'UPDATE activity_inputs SET withdrawn_at=? WHERE owner_id=? AND activity_id=? AND withdrawn_at IS NULL',
      )
      .run(clock(), owner, row.id);
    if (change.changes) {
      rebuild(db, owner, row.id);
      if (row.merged_into) rebuild(db, owner, row.merged_into);
      result.deleted++;
    }
  }
  db.prepare('INSERT INTO training_imports VALUES(?,?,?,?,?,?,?,?)').run(
    randomUUID(),
    owner,
    provider,
    clock(),
    result.created,
    result.updated,
    result.skipped,
    result.merged,
  );
  return result;
}
function action(db, owner, op, b) {
  const tz = zoneOf(db, owner);
  if (op === 'log') {
    const i = normalizeActivityInput(b, tz);
    const manualExercises = i.details.exercises;
    if (manualExercises != null) {
      if (b.kind !== 'workout') problem(400, '组次需要训练记录。');
      i.details = { ...i.details };
      delete i.details.exercises;
    }
    const id = createActivity(db, owner, b.kind || 'other', i);
    if (manualExercises != null) writeExercises(db, owner, id, normalizeExercises(manualExercises));
    return viewRow(db, owner, activity(db, owner, id));
  }
  if (op === 'update') {
    const r = activity(db, owner, b.id);
    checkVersion(r, b.version);
    if (r.deleted_at || r.merged_into) problem(409, '请先恢复或拆开这条记录。');
    const raw = db
      .prepare('SELECT * FROM activity_inputs WHERE owner_id=? AND activity_id=?')
      .get(owner, r.id);
    const oldCorrections = JSON.parse(raw.corrections);
    const original = raw.withdrawn_at
        ? combined(group(db, owner, r.id))
        : { ...rawInput(raw), ...oldCorrections },
      patch = {};
    for (const k of [
      'title',
      'localDate',
      'timezone',
      'period',
      'startedAt',
      'endedAt',
      'durationMinutes',
      'notes',
      'outingId',
      'details',
      'tags',
    ])
      if (Object.hasOwn(b, k)) patch[k] = b[k];
    if (
      (Object.hasOwn(patch, 'startedAt') || Object.hasOwn(patch, 'endedAt')) &&
      !Object.hasOwn(patch, 'durationMinutes')
    )
      patch.durationMinutes = null;
    if (Object.hasOwn(patch, 'startedAt') && patch.startedAt && !Object.hasOwn(patch, 'localDate'))
      patch.localDate = localTimestamp(
        instant(patch.startedAt),
        patch.timezone || original.timezone,
      ).slice(0, 10);
    const checked = normalizeActivityInput({ ...original, ...patch, kind:r.kind }, tz);
    if (r.kind === 'run' && db.prepare('SELECT 1 FROM run_sessions WHERE owner_id=? AND activity_id=?').get(owner, r.id)) {
      const measured = ['timezone', 'localDate', 'startedAt', 'endedAt', 'durationMinutes'];
      if (measured.some(key => checked[key] !== original[key]) || checked.details.distanceMeters !== original.details.distanceMeters)
        problem(409, '设备实测时间和里程已保存，可更正跑步标题和备注。');
    }
    if (patch.details?.exercises != null) {
      if (r.kind !== 'workout') problem(400, '组次需要训练记录。');
      // User corrections persist across imports; keep an explicit normalized override.
      checked.details = {
        ...checked.details,
        exercises: normalizeExercises(patch.details.exercises),
      };
    }
    for (const k of Object.keys(patch)) oldCorrections[k] = checked[k];
    db.prepare('UPDATE activity_inputs SET corrections=? WHERE owner_id=? AND activity_id=?').run(
      JSON.stringify(oldCorrections),
      owner,
      r.id,
    );
    if (Object.hasOwn(patch, 'details')) saveObservations(db, owner, r.id, checked.details);
    rebuild(db, owner, r.id);
    return viewRow(db, owner, activity(db, owner, r.id));
  }
  if (op === 'delete' || op === 'restore') {
    const r = activity(db, owner, b.id);
    checkVersion(r, b.version);
    if (r.merged_into) problem(409, '请先拆开这条记录。');
    if (op === 'restore' && !group(db, owner, r.id).length) problem(409, '该训练来源已撤回。');
    db.prepare(
      'UPDATE activities SET deleted_at=?,user_deleted=?,version=version+1,updated_at=? WHERE owner_id=? AND id=?',
    ).run(op === 'delete' ? clock() : null, op === 'delete' ? 1 : 0, clock(), owner, r.id);
    return { id: r.id, version: r.version + 1 };
  }
  if (op === 'purge') {
    const row = activity(db, owner, b.id);
    checkVersion(row, b.version);
    if (!row.user_deleted || row.merged_into) problem(409, '请先将这条记录移入回收站。');
    const items = db
      .prepare(
        'SELECT id FROM activities WHERE owner_id=? AND (merged_into=? OR id=?) ORDER BY (id=?)',
      )
      .all(owner, row.id, row.id, row.id);
    const present = new Set(
      db
        .prepare(
          'SELECT provider FROM activity_sources WHERE owner_id=? AND activity_id IN (SELECT ? UNION ALL SELECT id FROM activities INDEXED BY activity_merge_group WHERE owner_id=? AND merged_into=?)',
        )
        .all(owner, row.id, owner, row.id)
        .map((s) => s.provider),
    );
    for (const item of items) {
      const src = db
        .prepare('SELECT * FROM activity_sources WHERE owner_id=? AND activity_id=?')
        .get(owner, item.id);
      if (src) {
        const input = db
          .prepare(
            'SELECT title,started_at FROM activity_inputs WHERE owner_id=? AND activity_id=?',
          )
          .get(owner, item.id);
        const markers = [sourceMark(src.provider, src.account, src.external_id)];
        const other = src.provider === 'hevy-csv' ? 'hevy-api' : 'hevy-csv';
        if (['hevy-api', 'hevy-csv'].includes(src.provider) && input?.started_at && !present.has(other))
          markers.push(
            sourceMark(
              'cross-to-' + other,
              '',
              fingerprint({ input: { title: input.title, startedAt: input.started_at } }),
            ),
          );
        for (const marker of markers)
          db.prepare('INSERT OR IGNORE INTO activity_tombstones VALUES(?,?)').run(owner, marker);
      }
      db.prepare('DELETE FROM activities WHERE owner_id=? AND id=?').run(owner, item.id);
    }
    return { ok: true, deleted: items.length };
  }
  if (op === 'merge') return merge(db, owner, b.keepId, b.mergeId, b);
  if (op === 'keep-separate') {
    activity(db, owner, b.keepId);
    activity(db, owner, b.mergeId);
    keepSeparate(db, owner, b.keepId, b.mergeId);
    return { ok: true };
  }
  if (op === 'unmerge') {
    const r = activity(db, owner, b.mergeId);
    if (!r.merged_into) problem(409, '这条记录已经独立。');
    const parent = activity(db, owner, r.merged_into);
    if (parent.deleted_at) problem(409, '请先恢复合并后的记录。');
    db.prepare(
      'UPDATE activities SET merged_into=NULL,updated_at=?,version=version+1 WHERE owner_id=? AND id=?',
    ).run(clock(), owner, r.id);
    keepSeparate(db, owner, r.id, parent.id);
    rebuild(db, owner, parent.id);
    rebuild(db, owner, r.id);
    return { id: r.id, version: activity(db, owner, r.id).version };
  }
  if (op === 'preview' || op === 'import') {
    const batches = parseHevyCsv(b.csv, b.timezone ?? tz);
    if (op === 'preview') {
      const frequencies = new Map();
      const trash = trashedCounterparts(db, owner, 'hevy-csv');
      for (const w of batches) {
        const shape = fingerprint(w);
        frequencies.set(shape, (frequencies.get(shape) || 0) + 1);
      }
      return {
        count: batches.length,
        workouts: batches.map((w) =>
          previewOne(db, owner, w, frequencies.get(fingerprint(w)) === 1, trash),
        ),
      };
    }
    return installBatch(db, owner, batches, 'hevy-csv', 'file', [], b.matches);
  }
  if (op === 'sync-import') {
    if (b.deletedIds != null && !Array.isArray(b.deletedIds)) problem(400, '撤回记录编号无效。');
    return installBatch(
      db,
      owner,
      parseHevyWorkouts(b.workouts, b.timezone ?? tz),
      'hevy-api',
      sourceIdentifier(b.sourceAccount, '来源账户'),
      b.deletedIds || [],
    );
  }
  problem(404, '健康操作不存在。');
}
export function healthAction(db, owner, op, body = {}) {
  if (op === 'preview') return action(db, owner, op, body);
  const write = () => {
    const result = action(db, owner, op, body);
    const imported = op === 'import' || op === 'sync-import';
    if (
      op !== 'keep-separate' &&
      (!imported || result.created || result.updated || result.merged || result.deleted)
    ) {
      markRewards(db, owner);
      checkSurvivalRecovery(db, owner, Date.now());
    }
    return result;
  };
  if (db.isTransaction) return write();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    flushRewards(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function cursorKey(row) {
  return Buffer.from(JSON.stringify([row.local_date, row.sort_time, row.id])).toString('base64url');
}
function readCursor(v) {
  if (!v) return null;
  try {
    if (typeof v !== 'string' || v.length > 500) throw Error();
    const c = JSON.parse(Buffer.from(v, 'base64url').toString('utf8'));
    if (
      !Array.isArray(c) ||
      c.length !== 3 ||
      !/^\d{4}-\d\d-\d\d$/.test(c[0]) ||
      !/^\d\d:\d\d:\d\d$/.test(c[1]) ||
      typeof c[2] !== 'string'
    )
      throw Error();
    return c;
  } catch {
    problem(400, '时间线页码无效。');
  }
}
function weeklyView(db, owner, tz, stamp) {
  const to = localTimestamp(stamp, tz).slice(0, 10),
    from = new Date(Date.parse(to) - 6 * 86400000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT a.local_date,a.kind,a.duration_minutes,a.started_at,a.ended_at,
        r.segments,r.distance_m,r.active_ms FROM activities a
        LEFT JOIN run_sessions r ON a.kind='run' AND r.owner_id=a.owner_id AND r.activity_id=a.id
        WHERE a.owner_id=? AND a.merged_into IS NULL AND a.deleted_at IS NULL AND a.local_date BETWEEN ? AND ?`,
    )
    .all(owner, from, to);
  const intervals = [];
  const running = { count: 0, distanceMeters: 0, activeSeconds: 0 };
  let minutes = 0,
    workouts = 0,
    unknownDuration = 0;
  for (const r of rows) {
    if (r.kind === 'workout') workouts++;
    if (r.segments) {
      running.count++;
      running.distanceMeters += r.distance_m;
      running.activeSeconds += r.active_ms / 1000;
      for (const segment of JSON.parse(r.segments)) intervals.push([segment.start, segment.end]);
    } else if (r.started_at && r.ended_at)
      intervals.push([Date.parse(r.started_at), Date.parse(r.ended_at)]);
    else if (r.duration_minutes != null) minutes += r.duration_minutes;
    else unknownDuration++;
  }
  let end = -Infinity;
  for (const [start, stop] of intervals.sort((a, b) => a[0] - b[0])) {
    minutes += Math.max(0, stop - Math.max(start, end)) / 60000;
    end = Math.max(end, stop);
  }
  return {
    from,
    to,
    activities: rows.length,
    workouts,
    running,
    days: new Set(rows.map((r) => r.local_date)).size,
    durationMinutes: Math.round(minutes * 100) / 100,
    unknownDuration,
  };
}
export function timelinePage(db, owner, { cursor, limit = 40 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    problem(400, '时间线每页请取 1 至 200 条。');
  const key = readCursor(cursor),
    params = key ? [owner, ...key, limit + 1] : [owner, limit + 1];
  const rows = db
    .prepare(
      `SELECT * FROM activities WHERE owner_id=? AND merged_into IS NULL AND deleted_at IS NULL ` +
        (key ? 'AND (local_date,sort_time,id) < (?,?,?) ' : '') +
        'ORDER BY local_date DESC,sort_time DESC,id DESC LIMIT ?',
    )
    .all(...params);
  const page = rows.slice(0, limit);
  const records = page.map((r) => viewRow(db, owner, r)).filter(Boolean);
  return {
    records,
    nextCursor: rows.length > limit ? cursorKey(page.at(-1)) : null,
  };
}

function profileReadings(db, owner, today) {
  const visible = 'a.owner_id=? AND a.deleted_at IS NULL AND a.merged_into IS NULL AND a.local_date<=?';
  const recent = 'ORDER BY a.local_date DESC,a.sort_time DESC,a.created_at DESC,a.id DESC LIMIT 7';
  const fields = 'a.id, a.local_date AS day';
  const sleep = db.prepare(`SELECT ${fields},a.duration_minutes AS value FROM activities a
    WHERE ${visible} AND a.kind='sleep' AND a.duration_minutes IS NOT NULL ${recent}`).all(owner,today);
  const mood = db.prepare(`SELECT ${fields},a.title AS value FROM activities a JOIN journals j
    ON j.owner_id=a.owner_id AND j.activity_id=a.id WHERE ${visible} AND a.kind='journal' AND j.kind IN ('mood','心情','情绪') ${recent}`).all(owner,today);
  const measure = db.prepare(`SELECT ${fields}, json_extract(coalesce(json_extract(i.corrections,'$.details'),i.details),?) AS value
    FROM activities a JOIN activity_inputs i ON i.owner_id=a.owner_id AND i.activity_id=a.id
    WHERE ${visible} AND a.kind=? AND i.withdrawn_at IS NULL AND typeof(value) IN ('integer','real') ${recent}`);
  return { sleep, mood, heart:measure.all('$.bpm',owner,today,'heart_rate'), steps:measure.all('$.steps',owner,today,'steps') };
}

export function healthView(
  db,
  owner,
  { cursor, limit, zone = zoneOf(db, owner), stamp = Date.now(), summary = false } = {},
) {
  const { records, nextCursor } = timelinePage(db, owner, { cursor, limit });
  const candidates = [],
    seen = new Set();
  const imports = db
    .prepare(
      'SELECT id,provider,occurred_at AS occurredAt,created_count AS created,updated_count AS updated,skipped_count AS skipped,merged_count AS merged FROM training_imports WHERE owner_id=? ORDER BY occurred_at DESC,id DESC LIMIT 12',
    )
    .all(owner);
  const pending = db
    .prepare(
      // Start with this player's indexed sources. Joining on id alone lets a
      // fresh database scan every player's sources for each local activity.
      `SELECT a.id,a.local_date,a.title,a.started_at,a.period,a.timezone,s.provider,s.account
       FROM activity_sources s CROSS JOIN activities a ON a.owner_id=s.owner_id AND a.id=s.activity_id
       WHERE s.owner_id=? AND a.kind='workout' AND a.deleted_at IS NULL AND a.merged_into IS NULL
       ORDER BY a.updated_at DESC,a.id LIMIT 100`,
    )
    .all(owner);
  for (const item of pending) {
    for (const o of candidatesFor(db, owner, item, item.provider, item.account)) {
      const pair = [item.id, o.id].sort().join(':');
      if (seen.has(pair)) continue;
      candidates.push({
        keepId: o.id,
        mergeId: item.id,
        keepTitle: o.title,
        mergeTitle: item.title,
        localDate: item.local_date,
      });
      seen.add(pair);
      if (candidates.length >= 40) break;
    }
    if (candidates.length >= 40) break;
  }
  const trash = db
    .prepare(
      'SELECT id,kind,title,local_date AS localDate,version FROM activities WHERE owner_id=? AND user_deleted=1 AND merged_into IS NULL ORDER BY deleted_at DESC,id DESC LIMIT 200',
    )
    .all(owner);
  return {
    records,
    timeline: records,
    trash,
    nextCursor,
    states: healthStates(db, owner, { summary }),
    profileReadings: profileReadings(db, owner, localTimestamp(stamp, zone).slice(0,10)),
    weekly: weeklyView(db, owner, zone, stamp),
    candidates,
    imports,
  };
}
