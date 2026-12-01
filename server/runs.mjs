import { setImmediate as yieldToIo } from 'node:timers/promises';
import { runTargets } from '../shared/run-pace.js';
import { createRunDistance } from '../shared/run-distance.js';
import { problem } from './domain-common.mjs';
import { normalizeActivityInput, sourceHash } from './health-input.mjs';
import { createActivity } from './health.mjs';
import { markRewards } from './rewards.mjs';
import { validateZone } from './settings.mjs';

const dayMs = 86400000;
const maxChunks = 512;
const maxPoints = maxChunks * 1000;
const provider = '01player-run';

function uuid(value) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
    problem(400, '跑步编号无效。');
  return value.toLowerCase();
}

function integer(value, lo, hi) {
  return Number.isSafeInteger(value) && value >= lo && value <= hi;
}
function timestamp(value) {
  return integer(value, 0, 253402300799999);
}
function tombstoned(db, owner, runId) {
  const key = sourceHash([provider, 'device', runId]);
  if (
    db
      .prepare('SELECT 1 FROM activity_tombstones WHERE owner_id=? AND fingerprint=?')
      .get(owner, key)
  )
    problem(410, '这次跑步已被永久删除。');
}
function savedSession(db, owner, runId) {
  return db.prepare('SELECT * FROM run_sessions WHERE owner_id=? AND run_id=?').get(owner, runId);
}
function checkPoints(points) {
  if (!Array.isArray(points) || !integer(points.length, 1, 1000))
    problem(400, '每批需要 1 至 1000 个定位点。');
  let last = -1;
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 4) problem(400, '定位点格式有误。');
    const [at, lat, lon, accuracy] = point;
    if (
      !timestamp(at) ||
      at <= last ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180 ||
      !Number.isFinite(accuracy) ||
      accuracy < 0
    )
      problem(400, '请确认定位点的时间顺序、坐标和精度。');
    last = at;
  }
}

// Staging is idempotent by (owner, run, index). A retried chunk must restore
// expired staging even if the HTTP request previously returned a success.
export function uploadRunChunk(db, owner, body, ensureProfile) {
  const runId = uuid(body.runId),
    { index, points } = body;
  if (!integer(index, 0, maxChunks - 1)) problem(400, '跑步轨迹分块编号超出范围。');
  checkPoints(points);
  const json = JSON.stringify(points);
  const digest = sourceHash(points);
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureProfile();
    tombstoned(db, owner, runId);
    const now = Date.now();
    db.prepare('DELETE FROM run_upload_chunks WHERE uploaded_ms < ?').run(now - 30 * dayMs);
    const saved = savedSession(db, owner, runId);
    const existing = saved
      ? db
          .prepare(
            'SELECT digest FROM run_track_chunks WHERE owner_id=? AND activity_id=? AND chunk_index=?',
          )
          .get(owner, saved.activity_id, index)
      : db
          .prepare(
            'SELECT digest FROM run_upload_chunks WHERE owner_id=? AND run_id=? AND chunk_index=?',
          )
          .get(owner, runId, index);
    if (existing) {
      if (digest !== existing.digest) problem(409, '这次跑步的同一分块已有不同内容。');
    } else {
      if (saved) problem(409, '这次跑步的轨迹已经完整保存。');
      const count = db
        .prepare('SELECT COUNT(*) AS n FROM run_upload_chunks WHERE owner_id=?')
        .get(owner).n;
      if (count >= maxChunks * 2) problem(429, '待同步的跑步过多，请先完成已有跑步的同步。');
      db.prepare('INSERT INTO run_upload_chunks VALUES(?,?,?,?,?,?,?)').run(
        owner,
        runId,
        index,
        json,
        digest,
        points.length,
        now,
      );
    }
    db.exec('COMMIT');
    return { ok: true };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function manifest(body) {
  const runId = uuid(body.runId);
  const timezone = validateZone(body.timezone);
  const { endedAt, chunkCount, pointCount } = body;
  if (
    !timestamp(endedAt) ||
    !integer(chunkCount, 0, maxChunks) ||
    !integer(pointCount, 0, maxPoints) ||
    chunkCount > pointCount ||
    pointCount > chunkCount * 1000
  )
    problem(400, '跑步结束时间或轨迹分块数量无效。');
  if (!Array.isArray(body.segments) || !integer(body.segments.length, 1, 20000))
    problem(400, '跑步需要有效的开始与继续记录。');
  let prior = -1;
  const segments = body.segments.map((segment) => {
    if (
      !segment ||
      !timestamp(segment.start) ||
      !timestamp(segment.end) ||
      segment.start < prior ||
      segment.end < segment.start ||
      segment.end > endedAt
    )
      problem(400, '跑步活动区间重叠或时间无效。');
    prior = segment.end;
    return { start: segment.start, end: segment.end };
  });
  if (endedAt - segments[0].start > 30 * dayMs) problem(400, '单场跑步不能跨越 30 天。');
  if (body.targetMeters != null && !runTargets.includes(body.targetMeters)) problem(400, '跑步距离目标无效。');
  return { runId, timezone, endedAt, segments, chunkCount, pointCount, ...(body.targetMeters && { targetMeters: body.targetMeters }) };
}

// Measure in bounded batches outside a read/write transaction. Immutable chunk digests
// anchor this calculation to the data published by the later short write transaction.
export async function prepareRunFinish(db, owner, body, signal) {
  const run = manifest(body);
  const hash = sourceHash(run);
  const prepared = { run, hash, digests: [], distanceM: 0 };
  signal?.throwIfAborted();
  if (savedSession(db, owner, run.runId)) return prepared;
  tombstoned(db, owner, run.runId);
  const batches = db.prepare(`SELECT chunk_index,points,digest FROM run_upload_chunks
    WHERE owner_id=? AND run_id=? AND chunk_index>=? ORDER BY chunk_index LIMIT 4`);
  const track = createRunDistance(run.segments);
  let count = 0,
    lastTime = -1;
  while (prepared.digests.length < run.chunkCount) {
    const page = batches.all(owner, run.runId, prepared.digests.length);
    if (!page.length) {
      if (savedSession(db, owner, run.runId)) return prepared;
      problem(409, '跑步轨迹尚未完整，请从设备重新同步。');
    }
    for (const row of page) {
      if (row.chunk_index !== prepared.digests.length || row.chunk_index >= run.chunkCount)
        problem(409, '跑步分块与完成请求不一致，请从设备重新同步。');
      for (const point of JSON.parse(row.points)) {
        count++;
        if (point[0] <= lastTime) problem(400, '跑步轨迹的跨块时间顺序有误。');
        lastTime = point[0];
        if (track.add(point) === 'outside') problem(400, '定位点不在记录中的跑步时段。');
      }
      prepared.digests.push(row.digest);
    }
    if (prepared.digests.length < run.chunkCount) await yieldToIo(undefined, { signal });
  }
  if (count !== run.pointCount) problem(409, '跑步轨迹尚未完整，请从设备重新同步。');
  prepared.distanceM = track.distanceMeters;
  return prepared;
}

// The caller owns the same write transaction as the command receipt and rewards.
export function finishRun(db, owner, { run, hash, distanceM, digests }) {
  if (!db.isTransaction) throw Error('跑步保存需要写事务。');
  const saved = savedSession(db, owner, run.runId);
  if (saved) {
    if (saved.manifest_hash !== hash) problem(409, '同一场跑步已经保存了不同的时间或分块信息。');
    return { id: saved.activity_id, created: 0 };
  }
  tombstoned(db, owner, run.runId);
  const current = db
    .prepare(
      `SELECT chunk_index,digest FROM run_upload_chunks
    WHERE owner_id=? AND run_id=? ORDER BY chunk_index`,
    )
    .all(owner, run.runId);
  if (
    current.length !== run.chunkCount ||
    current.some((row, i) => row.chunk_index !== i || row.digest !== digests[i])
  )
    problem(409, '轨迹分块已变化，请从设备重新同步。');
  const active = run.segments.reduce((sum, { start, end }) => sum + (end - start), 0);
  const start = run.segments[0].start;
  const input = normalizeActivityInput(
    {
      title: '跑步',
      timezone: run.timezone,
      startedAt: new Date(start).toISOString(),
      endedAt: new Date(run.endedAt).toISOString(),
      durationMinutes: active / 60000,
      details: { distanceMeters: distanceM },
      notes:
        '跑步 ' +
        (distanceM / 1000).toFixed(2) +
        ' 公里，活动时间 ' +
        (active / 60000).toFixed(1) +
        ' 分钟。',
    },
    run.timezone,
  );
  const id = createActivity(db, owner, 'run', input);
  db.prepare('INSERT INTO activity_sources VALUES(?,?,?,?,?,?)').run(
    owner,
    id,
    provider,
    'device',
    run.runId,
    hash,
  );
  db.prepare('INSERT INTO run_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    owner,
    run.runId,
    id,
    start,
    run.endedAt,
    active,
    distanceM,
    run.pointCount,
    run.chunkCount,
    JSON.stringify(run.segments),
    hash,
    run.targetMeters ?? null,
  );
  db.prepare(
    `INSERT INTO run_track_chunks(owner_id,activity_id,chunk_index,points,digest)
    SELECT owner_id,?,chunk_index,points,digest FROM run_upload_chunks WHERE owner_id=? AND run_id=?`,
  ).run(id, owner, run.runId);
  db.prepare('DELETE FROM run_upload_chunks WHERE owner_id=? AND run_id=?').run(owner, run.runId);
  markRewards(db, owner);
  return { id, created: 1 };
}

function listCursor(value) {
  if (value == null) return null;
  try {
    if (typeof value !== 'string' || value.length > 180) throw Error();
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(decoded) || decoded.length !== 2 || !timestamp(decoded[0])) throw Error();
    return [decoded[0], uuid(decoded[1])];
  } catch {
    problem(400, '跑步记录页码无效。');
  }
}

export function listRuns(db, owner, { cursor, limit = 20 } = {}) {
  const key = listCursor(cursor);
  if (!integer(limit, 1, 100)) problem(400, '每页可读取 1 至 100 场跑步。');
  const rows = db
    .prepare(
      `SELECT r.activity_id AS id,r.run_id AS runId,r.started_ms,r.ended_ms,
    r.active_ms,r.target_m,r.distance_m AS distanceMeters,r.point_count AS pointCount,a.title FROM run_sessions r
    JOIN activities a ON a.owner_id=r.owner_id AND a.id=r.activity_id
    WHERE r.owner_id=? AND a.deleted_at IS NULL AND a.merged_into IS NULL ` +
        (key ? 'AND (r.started_ms,r.activity_id)<(?,?) ' : '') +
        'ORDER BY r.started_ms DESC,r.activity_id DESC LIMIT ?',
    )
    .all(owner, ...(key || []), limit + 1);
  const page = rows.slice(0, limit),
    last = page.at(-1);
  return {
    records: page.map(({ started_ms, ended_ms, active_ms, target_m, ...summary }) => ({
      ...summary,
      ...(target_m && { targetMeters: target_m }),
      startedAt: new Date(started_ms).toISOString(),
      endedAt: new Date(ended_ms).toISOString(),
      activeSeconds: active_ms / 1000,
    })),
    nextCursor:
      rows.length > limit
        ? Buffer.from(JSON.stringify([last.started_ms, last.id])).toString('base64url')
        : null,
  };
}

export function runRoute(db, owner, { id, cursor } = {}) {
  if (cursor != null && !/^(0|[1-9]\d{0,2})$/.test(String(cursor)))
    problem(400, '跑步轨迹页码无效。');
  const index = Number(cursor ?? 0);
  const session = db
    .prepare(
      `SELECT r.segments,r.chunk_count FROM run_sessions r JOIN activities a
    ON a.owner_id=r.owner_id AND a.id=r.activity_id
    WHERE r.owner_id=? AND r.activity_id=? AND a.deleted_at IS NULL AND a.merged_into IS NULL`,
    )
    .get(owner, uuid(id));
  if (!session) problem(404, '没有找到这次跑步。');
  if (index >= Math.max(1, session.chunk_count)) problem(400, '跑步轨迹页码超出范围。');
  const row = db
    .prepare(
      'SELECT points FROM run_track_chunks WHERE owner_id=? AND activity_id=? AND chunk_index=?',
    )
    .get(owner, id.toLowerCase(), index);
  return {
    points: row ? JSON.parse(row.points) : [],
    segments: index === 0 ? JSON.parse(session.segments) : [],
    nextCursor: index + 1 < session.chunk_count ? String(index + 1) : null,
  };
}

// Read historical tracks on demand. The same distance filter and pause segments
// used at save time determine the exact instant each kilometre was crossed.
export async function runSplits(db, owner, id, check = () => {}) {
  id = uuid(id);
  const first = runRoute(db, owner, { id });
  const splits = [];
  let lastMs = 0;
  const track = createRunDistance(first.segments, (before, meters, fromMs, toMs) => {
    let mark = (splits.length + 1) * 1000;
    while (mark <= before + meters) {
      const end = fromMs + (toMs - fromMs) * (mark - before) / meters;
      splits.push({ meters: 1000, seconds: (end - lastMs) / 1000 });
      lastMs = end;
      mark += 1000;
    }
  });
  let page = first;
  for (;;) {
    for (const point of page.points) track.add(point);
    if (page.nextCursor == null) break;
    await yieldToIo();
    check();
    page = runRoute(db, owner, { id, cursor: page.nextCursor });
  }
  const activeMs = first.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
  const tail = track.distanceMeters - splits.length * 1000;
  if (tail > 0) splits.push({ meters: tail, seconds: (activeMs - lastMs) / 1000 });
  else if (splits.length) splits.at(-1).seconds += (activeMs - lastMs) / 1000;
  return { splits };
}
