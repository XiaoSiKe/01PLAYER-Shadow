import { localDay, problem } from './domain-common.mjs';
import { lampAction } from './lamp-device.mjs';
import { lampOnline, lampPaired, markLampStop } from './lamp-connection.mjs';
import { rhythmState } from './rhythm.mjs';

const graceMs = 2_000;
const iso = stamp => new Date(stamp).toISOString();
const scheduleColumns = `confirmation_revision AS confirmationRevision,revision,status,due_at AS dueAt,wind_down_at AS windDownAt,wake_date AS wakeDate,timezone,
  command_id AS commandId,confirmed_at AS confirmedAt,updated_at AS updatedAt,queued_at AS queuedAt,applied_at AS appliedAt,reason,
  (SELECT checked_at FROM lamp_link_deliveries d WHERE d.command_id=lamp_schedules.command_id) AS checkedAt,
  (SELECT at FROM lamp_events e WHERE e.command_id=lamp_schedules.command_id AND e.kind='acknowledged' ORDER BY at DESC LIMIT 1) AS receivedAt`;

function boundDevice(db, owner, deviceId) {
  const device = typeof deviceId === 'string' && db.prepare(
    'SELECT id,manual_override,control_granted FROM lamp_devices WHERE owner_id=? AND id=?',
  ).get(owner, deviceId);
  if (!device) problem(404, '当前账号没有绑定这盏台灯。');
  return device;
}

export function lampScheduleState(db, owner, deviceId, { fullHistory = false } = {}) {
  boundDevice(db, owner, deviceId);
  const history = db.prepare(`SELECT ${scheduleColumns} FROM lamp_schedules
    WHERE owner_id=? AND device_id=? ORDER BY seq DESC LIMIT ?`).all(owner, deviceId, fullHistory ? -1 : 30);
  return { schedule: history[0] ?? null, history };
}

// Called inside the authenticated command transaction. A settled occurrence
// still supplies the revision for the player's next explicit confirmation.
export function changeLampSchedule(db, owner, action, body, { now = Date.now(), accountRevision = 0 } = {}) {
  const cancel = action === 'cancel-schedule';
  const allowed = cancel ? ['deviceId','expectedRevision'] : ['deviceId','expectedRevision','dueAt','windDownAt','wakeDate','timezone'];
  if (Object.keys(body).some(field => !allowed.includes(field)) ||
      !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0)
    problem(400, '请从最新的定时安排提交本次操作。');
  const device = boundDevice(db, owner, body.deviceId);
  const previous = db.prepare('SELECT seq,status,revision,command_id FROM lamp_schedules WHERE owner_id=? AND device_id=? ORDER BY seq DESC LIMIT 1')
    .get(owner, device.id);
  let revision = previous?.revision ?? 0;
  if (body.expectedRevision !== revision) problem(409, '台灯定时安排已更新，请刷新并重新确认。');
  const wasActive = previous?.status === 'armed' || previous?.status === 'queued';
  const at = iso(now);
  // A positive final check may already be travelling to the lamp. Once issued,
  // its short execution window ends with the receipt, invalidation or expiry.
  if (previous?.status === 'queued' && db.prepare(`SELECT 1 FROM lamp_link_deliveries proof
    JOIN lamp_commands c ON c.id=proof.command_id JOIN lamp_links link ON link.device_id=proof.device_id
    WHERE c.id=? AND c.status='delivered' AND c.expires_at>? AND proof.checked_at IS NOT NULL
      AND proof.interrupted_at IS NULL AND proof.generation=link.generation AND proof.session_epoch=link.session_epoch`)
    .get(previous.command_id, at)) problem(409, '已进入设备执行窗口，请等待回执或指令到期，再刷新操作。');
  function endPrevious(status) {
    if (previous.status === 'queued') markLampStop(db, owner, device.id, now);
    db.prepare("UPDATE lamp_schedules SET revision=revision+1,status=?,reason='user',updated_at=? WHERE seq=?")
      .run(status, at, previous.seq);
    revision++;
  }
  if (cancel) {
    if (!wasActive) problem(409, '本次安排已经结束，请刷新查看记录。');
    endPrevious('cancelled');
    return { ok: true, version: revision };
  }
  if (!device.control_granted) problem(403, '请先授予台灯控制权限。');
  if (device.manual_override) problem(409, '台灯正由玩家手动控制，请先解除手动覆盖。');
  if (!lampPaired(db, owner, device.id)) problem(409, '请先为这盏台灯配对设备。');
  const due = typeof body.dueAt === 'string' ? Date.parse(body.dueAt) : NaN;
  if (!Number.isFinite(due) || iso(due) !== body.dueAt || due <= now)
    problem(400, '请为本次放松灯光选择将来的执行时刻。');
  const { timezone } = db.prepare('SELECT timezone FROM players WHERE id=?').get(owner);
  const wake = body.wakeDate && body.wakeDate !== localDay(now, timezone) ? 'tomorrow' : 'nearest';
  const { plan } = rhythmState(db, owner, timezone, { wake, stamp: now, accountRevision });
  if (!plan) problem(409, '请先启用作息安排。');
  if ((Object.hasOwn(body, 'timezone') && body.timezone !== timezone) ||
      (Object.hasOwn(body, 'wakeDate') && body.wakeDate !== plan.date) ||
      (Object.hasOwn(body, 'windDownAt') && body.windDownAt !== plan.windDownAt))
    problem(409, '作息安排已更新，请重新核对起床日期、收尾时间和时区。');
  if (due >= Date.parse(plan.wakeAt)) problem(400, '本次灯光时间须早于所选安排的起床时间。');
  if (wasActive) endPrevious('rescheduled');
  db.prepare(`INSERT INTO lamp_schedules(owner_id,device_id,confirmation_revision,revision,status,due_at,wind_down_at,wake_date,timezone,confirmed_at,updated_at)
    VALUES(?,?,?,?,'armed',?,?,?,?,?,?)`).run(owner, device.id, revision + 1, revision + 1, body.dueAt, plan.windDownAt, plan.date, timezone, at, at);
  return { ok: true, version: revision + 1 };
}

export function interruptQueuedLampSchedule(db, owner, deviceId, now = Date.now(), reason = 'offline') {
  db.prepare(`UPDATE lamp_schedules SET revision=revision+1,status='missed',reason=?,updated_at=?
    WHERE owner_id=? AND device_id=? AND status='queued'`).run(reason, iso(now), owner, deviceId);
}

// The transport also checks its own command, credentials, session and TTL. An
// ordinary scene has no schedule revision; only timed commands add this guard.
export function isLampScheduleCommandCurrent(db, owner, deviceId, commandId, now = Date.now()) {
  const row = db.prepare(`SELECT s.status,s.due_at,d.control_granted,d.manual_override
    FROM lamp_schedules s JOIN lamp_devices d ON s.device_id=d.id
    WHERE s.owner_id=? AND s.device_id=? AND s.command_id=?`).get(owner, deviceId, commandId);
  if (!row) return true;
  const due = Date.parse(row.due_at);
  return row.status === 'queued' && !!row.control_granted && !row.manual_override && now >= due && now < due + graceMs;
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function recoverLampSchedules(db, now = Date.now()) {
  // Even a brief restart invalidates an undelivered occurrence that fell due
  // while the service was down. A future, explicitly confirmed occurrence survives.
  transaction(db, () => db.prepare(`UPDATE lamp_schedules SET revision=revision+1,status='missed',reason='restart',updated_at=?
    WHERE status='queued' OR (status='armed' AND due_at<=?)`).run(iso(now), iso(now)));
}

export function tickLampSchedules(db, stamp) {
  const probe = stamp ?? Date.now();
  const ready = db.prepare(`SELECT 1 FROM lamp_schedules WHERE
    (status='armed' AND due_at<=?) OR (status='queued' AND due_at<=?) LIMIT 1`).get(iso(probe), iso(probe - graceMs));
  if (!ready) return;
  transaction(db, () => {
    const now = stamp ?? Date.now();
    const at = iso(now);
    db.prepare(`UPDATE lamp_schedules SET status='missed',reason='expired',revision=revision+1,updated_at=?
      WHERE status='queued' AND due_at<=?`).run(at, iso(now - graceMs));
    const dueRows = db.prepare(`SELECT s.seq,s.due_at,s.owner_id,s.device_id,d.manual_override,d.control_granted
      FROM lamp_schedules s JOIN lamp_devices d ON d.id=s.device_id WHERE s.status='armed' AND s.due_at<=? ORDER BY s.due_at,s.seq`).all(at);
    for (const row of dueRows) {
      const due = Date.parse(row.due_at);
      // Recheck wall time for each row if a cohort becomes due together.
      const dispatch = stamp ?? Date.now();
      const dispatchedAt = iso(dispatch);
      let reason;
      if (dispatch >= due + graceMs) reason = 'late';
      else if (!row.control_granted) reason = 'revoked';
      else if (row.manual_override) reason = 'manual';
      else if (!lampOnline(db, row.owner_id, row.device_id, dispatch, due)) reason = 'offline';
      if (reason) {
        const status = reason === 'manual' ? 'manual' : reason === 'revoked' ? 'cancelled' : 'missed';
        db.prepare('UPDATE lamp_schedules SET revision=revision+1,status=?,reason=?,updated_at=? WHERE seq=?')
          .run(status, reason, dispatchedAt, row.seq);
        continue;
      }
      const { id } = lampAction(db, row.owner_id, 'scene', { deviceId: row.device_id, scene: 'relax' }, dispatch);
      db.prepare('UPDATE lamp_commands SET expires_at=? WHERE id=?').run(iso(due + graceMs), id);
      db.prepare(`UPDATE lamp_schedules SET revision=revision+1,status='queued',command_id=?,queued_at=?,updated_at=? WHERE seq=?`)
        .run(id, dispatchedAt, dispatchedAt, row.seq);
    }
  });
}

export function startLampScheduler(db) {
  recoverLampSchedules(db);
  return setInterval(() => {
    try {
      tickLampSchedules(db);
    } catch (error) {
      console.error('[lamp-scheduler]', error.code || error.name);
    }
  }, 250).unref();
}
