import { updatePace } from '../shared/run-pace';
import { openDB } from 'idb';
import { runDistanceStep } from '../shared/run-distance';

let database;
function store() {
  database ??= openDB('01player-foreground-runs', 1, {
    upgrade(db) {
      const runs = db.createObjectStore('runs', { keyPath: 'id' });
      runs.createIndex('owner', 'owner');
      db.createObjectStore('points', { keyPath: ['id', 'seq'] });
    },
  }).catch((error) => {
    database = null;
    throw error;
  });
  return database;
}

let watching = null;
function stopWatch() {
  if (watching) navigator.geolocation?.clearWatch(watching.handle);
  watching = null;
}

const range = (id, start = 0, end = Number.MAX_SAFE_INTEGER) =>
  IDBKeyRange.bound([id, start], [id, end]);
const notify = () => window.dispatchEvent(new Event('player-run-change'));
const runDeadline = (run) => run.segments[0].start + 30 * 86400000;
const limitNotice = '本场已达 30 天上限，请先结束并保存。';
function sumMs(run, now) {
  const until = Math.min(now, runDeadline(run));
  return run.segments.reduce(
    (total, s) => total + Math.max(0, (s.end ?? until) - s.start),
    0,
  );
}
function pendingEnd(run) {
  // Older versions stamped paused runs with the day they were reopened. Only
  // repair the envelope if the recorded activity already fits within 30 days.
  const segments = run.segments;
  if (!Array.isArray(segments) || !Number.isFinite(segments[0]?.start) ||
      !Number.isFinite(segments.at(-1)?.end)) return run.endedAt;
  const deadline = runDeadline(run);
  return segments.at(-1).end <= deadline ? Math.min(run.endedAt, deadline) : run.endedAt;
}
async function append(owner, id, position) {
  const { latitude, longitude, accuracy } = position.coords;
  const point = [Math.round(position.timestamp), latitude, longitude, accuracy];
  if (!point.every(Number.isFinite) || Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180 || accuracy < 0 || accuracy > 100000 ||
      point[0] > Date.now()) return;
  const db = await store();
  const tx = db.transaction(['runs', 'points'], 'readwrite');
  const runs = tx.objectStore('runs');
  const run = await runs.get(id);
  if (
    !run ||
    run.owner !== owner ||
    run.status !== 'running' ||
    point[0] > runDeadline(run) ||
    run.pointCount >= 512000 ||
    point[0] < run.segments.at(-1).start ||
    (run.lastTimestamp != null && point[0] <= run.lastTimestamp)
  )
    return;
  const step = runDistanceStep(run.last, point);
  await tx.objectStore('points').add({ id, seq: run.pointCount++, point });
  run.pace = updatePace(run.pace, step, point[0] - run.last?.[0]);
  run.last = step.anchor;
  run.lastTimestamp = point[0];
  run.distanceMeters += step.meters;
  await runs.put(run);
  await tx.done;
}
function watch(owner, active) {
  if (
    watching &&
    (watching.owner !== owner ||
      active?.id !== watching.id ||
      active.status !== 'running')
  )
    stopWatch();
  if (watching || active?.status !== 'running' || !navigator.geolocation)
    return;
  const tracker = { owner, id: active.id, handle: null, error: '' };
  watching = tracker;
  tracker.handle = navigator.geolocation.watchPosition(
    (position) => {
      if (watching !== tracker) return;
      tracker.error = '';
      append(owner, active.id, position).catch(() => {
        tracker.error = '定位点保存失败，请检查设备存储空间。';
      });
    },
    (error) => {
      if (watching !== tracker) return;
      tracker.error =
        error.code === 1
          ? '未获得定位权限，此次仅记录用时。'
          : '正在等待定位信号。';
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
}
export function detachWebRun() {
  stopWatch();
}
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const s = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
  return [
    s.slice(0, 8),
    s.slice(8, 12),
    s.slice(12, 16),
    s.slice(16, 20),
    s.slice(20),
  ].join('-');
}
export async function browserRun(action, owner, extra = {}) {
  if (!owner) throw Error('请先登录自己的档案。');
  const db = await store();
  if (action === 'chunk' || action === 'ack') {
    const tx = db.transaction(
      ['points', 'runs'],
      action === 'ack' ? 'readwrite' : 'readonly',
    );
    const runs = tx.objectStore('runs');
    const run = await runs.get(extra.id);
    if (!run && action === 'ack') return {};
    if (!run || run.owner !== owner || run.status !== 'finished')
      throw Error('没有找到这场待同步跑步。');
    const points = tx.objectStore('points');
    if (action === 'chunk')
      return {
        points: (
          await points.getAll(
            range(run.id, extra.index * 1000, (extra.index + 1) * 1000 - 1),
          )
        ).map((row) => row.point),
      };
    await points.delete(range(run.id));
    await runs.delete(run.id);
    await tx.done;
    return {};
  }
  const reading = action === 'status' || action === 'pending';
  const tx = db.transaction('runs', reading ? 'readonly' : 'readwrite');
  const rows = await tx.store.index('owner').getAll(owner);
  const pending = rows.filter((r) => r.status === 'finished');
  if (action === 'pending')
    return {
      runs: pending.map((r) => ({
        id: r.id,
        targetMeters: r.targetMeters,
        timezone: r.timezone,
        segments: r.segments,
        endedAt: pendingEnd(r),
        pointCount: r.pointCount,
        chunkCount: Math.ceil(r.pointCount / 1000),
      })),
    };
  let active = rows.find((r) => r.status !== 'finished');
  const now = Date.now();
  if (!reading) {
    if (action === 'start') {
      if (active) throw Error('已有一场跑步进行中。');
      active = {
        owner,
        id: uuid(),
        status: 'running',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        segments: [{ start: now }],
        targetMeters: extra.targetMeters,
        distanceMeters: 0,
        pointCount: 0,
        last: null,
      };
    } else {
      if (!active) throw Error('当前没有进行中的跑步。');
      const deadline = runDeadline(active);
      const recordedNow = Math.min(now, deadline);
      const last = active.segments.at(-1);
      if (action === 'resume' && active.status === 'paused') {
        const start = Math.max(now, last.end + 1);
        if (start >= deadline) throw Error(limitNotice);
        if (active.segments.length >= 20000)
          throw Error('本场暂停次数已满，请结束并保存这次跑步。');
        active.segments.push({ start });
        active.status = 'running';
      } else if (
        (action === 'pause' && active.status === 'running') ||
        action === 'finish'
      ) {
        if (last.end == null)
          last.end = Math.max(recordedNow, last.start + 1, active.lastTimestamp || 0);
        active.status = action === 'finish' ? 'finished' : 'paused';
        if (action === 'finish') active.endedAt = Math.max(last.end, recordedNow);
      } else throw Error('跑步状态已变化，请重新查看。');
      active.last = null;
      active.pace = null;
    }
    await tx.store.put(active);
  }
  await tx.done;
  const completed = active?.status === 'finished';
  if (completed) active = null;
  const expired = active && now >= runDeadline(active);
  watch(owner, expired ? null : active);
  if (!reading) notify();
  return {
    active: active
      ? {
          id: active.id,
          status: active.status,
          targetMeters: active.targetMeters,
          startedAt: new Date(active.segments[0].start).toISOString(),
          activeSeconds: Math.floor(sumMs(active, now) / 1000),
          distanceMeters: active.distanceMeters,
          currentPace: active.last && now - active.last[0] < 20000 ? active.pace : null,
          pointCount: active.pointCount,
        }
      : null,
    pendingCount: pending.length + Number(completed),
    locationNotice: expired ? limitNotice : active && !navigator.geolocation ? '当前页面无法使用定位，仅记录用时。' : watching?.error || '',
  };
}
