import { runTargets, updatePace } from '../shared/run-pace.js';
import { runDistanceStep } from '../shared/run-distance.js';

// The same SQL and transitions run in the background task and in the node:sqlite regression.
const schema = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA secure_delete=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, timezone TEXT NOT NULL, status TEXT NOT NULL,
 started_at INTEGER NOT NULL, ended_at INTEGER, distance REAL NOT NULL DEFAULT 0,
 point_count INTEGER NOT NULL DEFAULT 0, last_time INTEGER NOT NULL DEFAULT -1,
 anchor_time INTEGER, anchor_lat REAL, anchor_lon REAL, anchor_accuracy REAL
);
CREATE UNIQUE INDEX IF NOT EXISTS owner_active ON runs(owner) WHERE status!='finished';
CREATE UNIQUE INDEX IF NOT EXISTS one_recorder ON runs(status) WHERE status='running';
CREATE TABLE IF NOT EXISTS segments(
 run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
 start INTEGER NOT NULL, end INTEGER, PRIMARY KEY(run_id,seq)
);
CREATE TABLE IF NOT EXISTS points(
 run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
 stamp INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, accuracy REAL NOT NULL,
 PRIMARY KEY(run_id,seq)
);
`;
export const chunkSize = 1000;
export const maxPoints = 512000;
const maxElapsedMs = 30 * 86400000;
export const maxSegments = 20000;

export function initialize(db) {
  db.execSync(schema);
  const columns = db.getAllSync('PRAGMA table_info(runs)').map(column => column.name);
  if (!columns.includes('target_m')) db.execSync('ALTER TABLE runs ADD COLUMN target_m INTEGER');
  if (!columns.includes('pace'))
    db.execSync('ALTER TABLE runs ADD COLUMN pace REAL');
  return db;
}
function transaction(db, work) {
  db.execSync('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.execSync('COMMIT');
    return result;
  } catch (error) {
    db.execSync('ROLLBACK');
    throw error;
  }
}
export function offlineOwner(db) {
  return db.getFirstSync("SELECT value FROM settings WHERE key='owner'")?.value ?? null;
}
function current(db, owner) {
  return db.getFirstSync("SELECT * FROM runs WHERE owner=? AND status!='finished'", owner);
}
function segments(db, id) {
  return db.getAllSync('SELECT start,end FROM segments WHERE run_id=? ORDER BY seq', id);
}
function pause(db, id, now) {
  db.runSync(
    `UPDATE segments SET end=MAX(start,(SELECT MAX(last_time,MIN(?,started_at+?)) FROM runs WHERE id=?))
    WHERE run_id=? AND end IS NULL`,
    now,
    maxElapsedMs,
    id,
    id,
  );
  db.runSync("UPDATE runs SET status='paused',anchor_time=NULL WHERE id=?", id);
}
function closeAtLastFix(db, r) {
  const segment = db.getFirstSync(
    'SELECT start FROM segments WHERE run_id=? AND end IS NULL',
    r.id,
  );
  const end =
    db.getFirstSync(
      'SELECT max(stamp) AS last FROM points WHERE run_id=? AND stamp>=? AND accuracy<=50',
      r.id,
      segment.start,
    ).last ?? segment.start;
  // Unreliable trailing fixes cannot belong to a segment closed at its last reliable sample.
  db.runSync('DELETE FROM points WHERE run_id=? AND stamp>?', r.id, end);
  db.runSync(
    `UPDATE runs SET last_time=COALESCE((SELECT MAX(stamp) FROM points WHERE run_id=?),-1),
      point_count=(SELECT count(*) FROM points WHERE run_id=?) WHERE id=?`,
    r.id,
    r.id,
    r.id,
  );
  pause(db, r.id, end);
  return end;
}
function setting(db, key) {
  return db.getFirstSync('SELECT value FROM settings WHERE key=?', key)?.value;
}
export function needsForegroundRecovery(db, owner, processId) {
  const r = current(db, owner);
  return Boolean(
    processId &&
      r?.status === 'running' &&
      (setting(db, 'process/' + r.id) !== processId || setting(db, 'review/' + r.id)),
  );
}
export function interrupted(db, owner, reason = '系统已中断定位，请检查权限后继续。') {
  return transaction(db, () => {
    const r = current(db, owner);
    if (r?.status !== 'running') return;
    closeAtLastFix(db, r);
    db.runSync('INSERT OR REPLACE INTO settings VALUES(?,?)', 'notice/' + r.id, reason);
  });
}
export function bind(db, owner, now) {
  if (owner !== null && (typeof owner !== 'string' || !owner || owner.length > 160))
    throw Error('请先登录，再开始跑步。');
  return transaction(db, () => {
    const previous = offlineOwner(db);
    if (previous === owner) return false;
    const active = previous && current(db, previous);
    if (active?.status === 'running') pause(db, active.id, now);
    if (owner) db.runSync("INSERT OR REPLACE INTO settings VALUES('owner',?)", owner);
    else db.runSync("DELETE FROM settings WHERE key='owner'");
    return Boolean(active?.status === 'running');
  });
}
export function status(db, owner, now) {
  const row = current(db, owner);
  const active = row && {
    id: row.id,
    startedAt: new Date(row.started_at).toISOString(),
    status: row.status,
    ...(row.target_m && { targetMeters: row.target_m }),
    activeSeconds: Math.floor(
      segments(db, row.id).reduce(
        (ms, segment) =>
          ms +
          Math.max(
            0,
            (segment.end ?? Math.min(now, row.started_at + maxElapsedMs)) - segment.start,
          ),
        0,
      ) / 1000,
    ),
    distanceMeters: Math.round(row.distance),
    currentPace: row.status === 'running' && row.anchor_time != null && now - row.anchor_time < 20000 ? row.pace : null,
    pointCount: row.point_count,
  };
  const count = db.getFirstSync(
    "SELECT count(*) AS n FROM runs WHERE owner=? AND status='finished'",
    owner,
  );
  const locationNotice = row
    ? db.getFirstSync('SELECT value FROM settings WHERE key=?', 'notice/' + row.id)?.value
    : '';
  return { active, pendingCount: count.n, locationNotice: locationNotice || '' };
}
export function change(db, owner, action, now, { id, timezone, processId, targetMeters } = {}) {
  if (!owner || offlineOwner(db) !== owner) throw Error('请使用开始跑步时的账号。');
  return transaction(db, () => {
    const row = current(db, owner);
    if (action === 'start') {
      if (row) return row.id;
      db.runSync(
        "INSERT INTO runs(id,owner,timezone,status,started_at,target_m) VALUES(?,?,?,'running',?,?)",
        id,
        owner,
        timezone,
        now,
        runTargets.includes(targetMeters) ? targetMeters : null,
      );
      db.runSync('INSERT INTO segments VALUES(?,?,?,NULL)', id, 0, now);
      if (processId)
        db.runSync('INSERT OR REPLACE INTO settings VALUES(?,?)', 'process/' + id, processId);
      return id;
    }
    if (!row) throw Error('没有正在记录的跑步。');
    now = Math.min(now, row.started_at + maxElapsedMs);
    if (action === 'resume' && row.status === 'paused') {
      db.runSync('DELETE FROM settings WHERE key IN (?,?)', 'notice/' + row.id, 'review/' + row.id);
      if (processId)
        db.runSync('INSERT OR REPLACE INTO settings VALUES(?,?)', 'process/' + row.id, processId);
      if (now >= row.started_at + maxElapsedMs) throw Error('本场已达 30 天上限，请先结束并保存。');
      const last = db.getFirstSync(
        'SELECT seq,end FROM segments WHERE run_id=? ORDER BY seq DESC LIMIT 1',
        row.id,
      );
      if (last.seq + 1 >= maxSegments) throw Error('本场暂停次数已满，请结束并保存这次跑步。');
      db.runSync(
        'INSERT INTO segments VALUES(?,?,?,NULL)',
        row.id,
        last.seq + 1,
        Math.max(now, last.end + 1),
      );
      db.runSync("UPDATE runs SET status='running',anchor_time=NULL WHERE id=?", row.id);
    }
    if ((action === 'pause' || action === 'finish') && row.status === 'running')
      pause(db, row.id, now);
    if (action === 'finish')
      db.runSync(
        'DELETE FROM settings WHERE key IN (?,?,?)',
        'notice/' + row.id,
        'review/' + row.id,
        'process/' + row.id,
      );
    if (action === 'finish')
      db.runSync(
        `UPDATE runs SET status='finished',
      ended_at=MAX(?,(SELECT max(end) FROM segments WHERE run_id=?)) WHERE id=?`,
        now,
        row.id,
        row.id,
      );
    return row.id;
  });
}
export function appendPoints(db, locations, now = Date.now(), processId) {
  return transaction(db, () => {
    let r = db.getFirstSync("SELECT * FROM runs WHERE status='running'");
    if (!r) return;
    const ordered = [...locations].sort((a, b) => a.timestamp - b.timestamp);
    if (processId && setting(db, 'process/' + r.id) !== processId) {
      // A new native process may receive real background fixes before the next foreground launch.
      // Preserve that portion in a fresh segment so that the missing interval contributes zero time.
      const first = ordered.find(
        (p) =>
          Number.isFinite(p.timestamp) &&
          p.timestamp > r.last_time &&
          p.timestamp <= now &&
          p.timestamp <= r.started_at + maxElapsedMs &&
          Number.isFinite(p.coords?.accuracy) &&
          p.coords.accuracy >= 0 &&
          p.coords.accuracy <= 50 &&
          Math.abs(p.coords.latitude) <= 90 &&
          Math.abs(p.coords.longitude) <= 180,
      );
      if (!first) return;
      const end = closeAtLastFix(db, r);
      const next = db.getFirstSync(
        'SELECT max(seq)+1 AS seq FROM segments WHERE run_id=?',
        r.id,
      ).seq;
      if (next >= maxSegments) return;
      db.runSync(
        'INSERT INTO segments VALUES(?,?,?,NULL)',
        r.id,
        next,
        Math.max(end + 1, Math.round(first.timestamp)),
      );
      db.runSync("UPDATE runs SET status='running' WHERE id=?", r.id);
      db.runSync('INSERT OR REPLACE INTO settings VALUES(?,?)', 'process/' + r.id, processId);
      db.runSync("INSERT OR REPLACE INTO settings VALUES(?,'1')", 'review/' + r.id);
      r = current(db, r.owner);
    }
    const seg = db.getFirstSync('SELECT start FROM segments WHERE run_id=? AND end IS NULL', r.id);
    for (const location of ordered) {
      const t = Math.round(location.timestamp);
      const { latitude: lat, longitude: lon, accuracy } = location.coords || {};
      if (
        ![t, lat, lon, accuracy].every(Number.isFinite) ||
        t < seg.start ||
        t <= r.last_time ||
        t > now ||
        t > r.started_at + maxElapsedMs ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180 ||
        accuracy < 0 ||
        accuracy > 100000 ||
        r.point_count >= maxPoints
      )
        continue;
      db.runSync(
        'INSERT INTO points VALUES(?,?,?,?,?,?)',
        r.id,
        r.point_count++,
        t,
        lat,
        lon,
        accuracy,
      );
      r.last_time = t;
      const anchor =
        r.anchor_time === null
          ? null
          : [r.anchor_time, r.anchor_lat, r.anchor_lon, r.anchor_accuracy];
      const step = runDistanceStep(anchor, [t, lat, lon, accuracy]);
      r.pace = updatePace(r.pace, step, t - anchor?.[0]);
      r.distance += step.meters;
      [r.anchor_time, r.anchor_lat, r.anchor_lon, r.anchor_accuracy] = step.anchor ?? [
        null,
        null,
        null,
        null,
      ];
    }
    db.runSync(
      `UPDATE runs SET point_count=?,last_time=?,distance=?,pace=?,anchor_time=?,anchor_lat=?,
      anchor_lon=?,anchor_accuracy=? WHERE id=?`,
      r.point_count,
      r.last_time,
      r.distance,
      r.pace,
      r.anchor_time,
      r.anchor_lat,
      r.anchor_lon,
      r.anchor_accuracy,
      r.id,
    );
  });
}
export function pending(db, owner) {
  const rows = db.getAllSync(
    "SELECT * FROM runs WHERE owner=? AND status='finished' ORDER BY ended_at,id LIMIT 12",
    owner,
  );
  return {
    runs: rows.map((r) => ({
      id: r.id,
      timezone: r.timezone,
      segments: segments(db, r.id),
      endedAt: r.ended_at,
      ...(r.target_m && { targetMeters: r.target_m }),
      chunkCount: Math.ceil(r.point_count / chunkSize),
      pointCount: r.point_count,
    })),
  };
}
export function chunk(db, owner, id, index) {
  const run = db.getFirstSync(
    "SELECT point_count FROM runs WHERE owner=? AND id=? AND status='finished'",
    owner,
    id,
  );
  if (!run || !Number.isSafeInteger(index) || index < 0 || index * chunkSize >= run.point_count)
    throw Error('找不到这段运动记录。');
  const rows = db.getAllSync(
    'SELECT stamp,lat,lon,accuracy FROM points WHERE run_id=? AND seq>=? ORDER BY seq LIMIT ?',
    id,
    index * chunkSize,
    chunkSize,
  );
  return { points: rows.map((r) => [r.stamp, r.lat, r.lon, r.accuracy]) };
}
export function ack(db, owner, id) {
  db.runSync("DELETE FROM runs WHERE id=? AND owner=? AND status='finished'", id, owner);
}
