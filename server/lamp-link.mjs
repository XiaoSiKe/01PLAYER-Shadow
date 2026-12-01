import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import RateLimiterMemory from 'rate-limiter-flexible/lib/RateLimiterMemory.js';
import { lampOnline, lampOnlineMs, markLampStop } from './lamp-connection.mjs';
import { command, problem } from './db.mjs';
import { interruptQueuedLampSchedule, isLampScheduleCommandCurrent } from './lamp-schedules.mjs';

export { lampLinkState, lampOnline, lampPaired, markLampStop } from './lamp-connection.mjs';
const codeLifetimeMs = 5 * 60_000;
const finalCheckTimeoutMs = 2_500;
const live = "status IN ('pending','delivered')";
const secretPattern = /^[a-zA-Z0-9_-]{43}$/;
const operationPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const commandPattern = /^[a-f0-9-]{36}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const iso = ms => new Date(ms).toISOString();
const shape = {
  pair: ['pairCode'], connect: [], poll: ['sessionId'], check: ['sessionId','id'], ack: ['sessionId','id'],
  report: ['sessionId','id','appliedAt'], manual: ['sessionId','operationId','brightness','colorTemperatureK'],
  resume: ['sessionId','operationId'],
};

function reject(status, code, message) {
  throw Object.assign(new Error(message), { status, lampCode: code });
}

function exact(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== fields.length ||
      fields.some(key => !Object.hasOwn(body,key))) problem(400, '设备请求字段不符合协议。');
}

export function createLampPairLimiter() {
  const limiter = new RateLimiterMemory({ points: 20, duration: 60 });
  return async peer => {
    try { await limiter.consume(peer); }
    catch (error) {
      if (!Number.isFinite(error.msBeforeNext)) throw error;
      throw Object.assign(Error('配对尝试过多，请稍后再试。'), { status: 429, retryAfter: Math.ceil(error.msBeforeNext/1000) });
    }
  };
}

export function issueLampPairCode(db, key, owner, requestKey, body, now = Date.now()) {
  exact(body, ['deviceId']);
  if (typeof body.deviceId !== 'string') problem(400, '请选择已绑定的台灯。');
  // Retried HTTP responses may reproduce only the still active one-time code.
  const code = createHmac('sha256', key).update(JSON.stringify(['lamp-pair-v1', owner, body.deviceId, requestKey]))
    .digest('hex').slice(0,12).toUpperCase();
  const digest = hash(code);
  command(db,owner,requestKey,{ route: 'lamp/pair-code', body },() => {
    if (!db.prepare('SELECT 1 FROM lamp_devices WHERE owner_id=? AND id=?').get(owner,body.deviceId))
      problem(404, '当前账号没有绑定这盏台灯。');
    db.prepare(`INSERT INTO lamp_links(owner_id,device_id,pair_code_hash,pair_expires_at) VALUES(?,?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET pair_code_hash=excluded.pair_code_hash,pair_expires_at=excluded.pair_expires_at`)
      .run(owner,body.deviceId,digest,iso(now+codeLifetimeMs));
  });
  const row = db.prepare(`SELECT pair_expires_at FROM lamp_links WHERE owner_id=? AND device_id=?
    AND pair_code_hash=? AND pair_expires_at>?`).get(owner,body.deviceId,digest,iso(now));
  if (!row) problem(409, '这次配对码已失效，请重新生成。');
  return { pairCode: code, expiresAt: row.pair_expires_at };
}

function invalidateConnection(db, link, now, reason = 'offline') {
  const until = link.last_seen_at ? Math.min(now,Date.parse(link.last_seen_at)+lampOnlineMs) : now;
  markLampStop(db,link.owner_id,link.device_id,until);
  interruptQueuedLampSchedule(db,link.owner_id,link.device_id,now,reason);
  db.prepare(`UPDATE lamp_commands SET status='superseded' WHERE device_id=? AND ${live}`).run(link.device_id);
}

export function resetLampConnections(db, now = Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const link of db.prepare('SELECT * FROM lamp_links WHERE session_hash IS NOT NULL').all())
      invalidateConnection(db,link,now,'restart');
    db.exec('UPDATE lamp_links SET session_hash=NULL,connected_at=NULL WHERE session_hash IS NOT NULL');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function redeem(db, code, now) {
  const link = typeof code === 'string' && /^[A-F0-9]{12}$/.test(code) &&
    db.prepare('SELECT * FROM lamp_links WHERE pair_code_hash=? AND pair_expires_at>?').get(hash(code),iso(now));
  if (!link) reject(401,'invalid_pair_code','配对码无效或已过期。');
  invalidateConnection(db,link,now);
  // A browser-only manual preview has no physical switch to release after first pairing.
  if (!link.token_hash) db.prepare('UPDATE lamp_devices SET manual_override=0 WHERE id=?').run(link.device_id);
  const token = secret();
  db.prepare(`UPDATE lamp_links SET token_hash=?,generation=generation+1,pair_code_hash=NULL,pair_expires_at=NULL,
    session_hash=NULL,connected_at=NULL,last_seen_at=NULL WHERE device_id=?`).run(hash(token),link.device_id);
  return { deviceId: link.device_id, token };
}

function requireCredential(db, authorization) {
  const token = typeof authorization === 'string' && /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(authorization)?.[1];
  const link = token && db.prepare('SELECT * FROM lamp_links WHERE token_hash=?').get(hash(token));
  if (!link) reject(401,'invalid_credential','设备凭证无效，请重新配对。');
  return link;
}

function connect(db, link, now) {
  invalidateConnection(db,link,now);
  const sessionId = secret();
  const at = iso(now);
  db.prepare(`UPDATE lamp_links SET session_hash=?,session_epoch=session_epoch+1,connected_at=?,last_seen_at=? WHERE device_id=?`)
    .run(hash(sessionId),at,at,link.device_id);
  return { sessionId, serverTime: at };
}

function requireSession(db, link, sessionId, now) {
  if (typeof sessionId !== 'string' || !secretPattern.test(sessionId) || hash(sessionId) !== link.session_hash ||
      !lampOnline(db,link.owner_id,link.device_id,now))
    reject(409,'stale_session','设备连接已失效，请重新连接。');
}

function event(db, link, kind, at, id = null) {
  db.prepare('INSERT INTO lamp_events(owner_id,device_id,kind,at,command_id) VALUES(?,?,?,?,?)')
    .run(link.owner_id,link.device_id,kind,at,id);
}

function loadCommand(db, link, id) {
  if (typeof id !== 'string' || !commandPattern.test(id)) problem(400, '设备命令编号无效。');
  return db.prepare(`SELECT c.id,c.device_id AS deviceId,c.brightness,c.color_temperature_k AS colorTemperatureK,
    c.expires_at AS expiresAt,c.acknowledged_at AS acknowledgedAt,c.status,d.generation,d.session_epoch,d.checked_at,d.interrupted_at
    FROM lamp_commands c LEFT JOIN lamp_link_deliveries d ON d.command_id=c.id WHERE c.device_id=? AND c.id=?`).get(link.device_id,id);
}

function permitted(db, link, row, now) {
  if (!row || !['pending','delivered'].includes(row.status) || row.expiresAt <= iso(now)) return false;
  return !!db.prepare('SELECT 1 FROM lamp_devices WHERE id=? AND control_granted=1 AND manual_override=0').get(link.device_id) &&
    isLampScheduleCommandCurrent(db,link.owner_id,link.device_id,row.id,now);
}

function sameDelivery(link, row) {
  return row?.generation === link.generation && row.session_epoch === link.session_epoch;
}

function output(row, at) {
  const command = row && { id: row.id, deviceId: row.deviceId, brightness: row.brightness,
    colorTemperatureK: row.colorTemperatureK, expiresAt: row.expiresAt };
  return { command: command ?? null, serverTime: at };
}

function poll(db, link, now) {
  const at = iso(now);
  db.prepare(`UPDATE lamp_commands SET status='expired' WHERE device_id=? AND ${live} AND expires_at<=?`).run(link.device_id,at);
  const pending = db.prepare(`SELECT id FROM lamp_commands WHERE device_id=? AND ${live}`).get(link.device_id);
  const row = pending && loadCommand(db,link,pending.id);
  if (!permitted(db,link,row,now)) return output(null,at);
  if (row.status === 'pending') {
    db.prepare("UPDATE lamp_commands SET status='delivered' WHERE id=?").run(row.id);
    db.prepare('INSERT INTO lamp_link_deliveries(owner_id,device_id,command_id,generation,session_epoch) VALUES(?,?,?,?,?)')
      .run(link.owner_id,link.device_id,row.id,link.generation,link.session_epoch);
    event(db,link,'delivered',at,row.id);
  } else if (!sameDelivery(link,row)) return output(null,at);
  return output(row,at);
}

function check(db, link, id, now) {
  const row = loadCommand(db,link,id);
  const at = iso(now);
  if (!sameDelivery(link,row) || row.status !== 'delivered' || !permitted(db,link,row,now)) return output(null,at);
  db.prepare('UPDATE lamp_link_deliveries SET checked_at=COALESCE(checked_at,?) WHERE command_id=?').run(at,id);
  return output(row,at);
}

function acknowledge(db, link, row, appliedAt, receivedAt) {
  db.prepare("UPDATE lamp_commands SET status='acknowledged',acknowledged_at=? WHERE id=?").run(appliedAt,row.id);
  event(db,link,'acknowledged',receivedAt,row.id);
  return { ok: true, id: row.id };
}

function ack(db, link, {id,appliedAt}, now) {
  const row = loadCommand(db,link,id);
  if (!sameDelivery(link,row) || !row.checked_at) reject(409,'invalid_command','此连接没有核验过该命令。');
  if (appliedAt !== undefined) return acceptReport(db,link,row,appliedAt,now);
  if (row.status === 'acknowledged') return { ok:true,id };
  if (!permitted(db,link,row,now)) reject(409,'invalid_command','命令已失效。');
  return acknowledge(db,link,row,iso(now),iso(now));
}

function acceptReport(db, link, row, appliedAt, now) {
  const ms = typeof appliedAt === 'string' ? Date.parse(appliedAt) : NaN;
  if (!Number.isFinite(ms) || iso(ms) !== appliedAt) problem(400, '执行时间须为 UTC 毫秒时间戳。');
  if (row?.generation !== link.generation || !row.checked_at || appliedAt < row.checked_at || appliedAt >= row.expiresAt)
    reject(409,'invalid_report','执行记录超出设备核验的有效时段。');
  if (row.status === 'acknowledged') {
    if (row.acknowledgedAt !== appliedAt) reject(409,'invalid_report','该命令已记录了不同的执行时刻。');
    return { ok:true,id:row.id };
  }
  const beforeStop = row.interrupted_at && appliedAt < row.interrupted_at;
  const stillValid = !row.interrupted_at && sameDelivery(link,row) && row.status === 'delivered' && permitted(db,link,row,ms);
  if (!beforeStop && !stillValid)
    reject(409,'invalid_report','该执行报告无法核实。');
  // The device includes the entire final-check RTT in its upper bound. A short
  // return path can deliver that evidence before the server clock reaches it.
  if (ms > now + finalCheckTimeoutMs) reject(409,'invalid_report','设备执行时间上界超出核验往返时限。');
  if (ms > now) reject(409,'report_clock_pending','服务时钟尚未到达设备记录的执行时间上界。');
  return acknowledge(db,link,row,appliedAt,iso(now));
}

function manual(db, link, { operationId, brightness, colorTemperatureK }, now) {
  if (!Number.isInteger(brightness) || brightness < 0 || brightness > 100 ||
      !Number.isInteger(colorTemperatureK) || colorTemperatureK < 2700 || colorTemperatureK > 6500)
    problem(400,'亮度须为 0 至 100 的整数，色温须在 2700 至 6500 K 之间。');
  const previous = db.prepare(`SELECT c.id,c.brightness,c.color_temperature_k FROM lamp_knob_operations k
    JOIN lamp_commands c ON c.id=k.command_id WHERE k.device_id=? AND k.operation_id=?`).get(link.device_id,operationId);
  if (previous) {
    if (previous.brightness !== brightness || previous.color_temperature_k !== colorTemperatureK)
      reject(409,'operation_conflict','相同操作编号的调光值不一致。');
    return {ok:true,id:previous.id};
  }
  const at = iso(now);
  const id = randomUUID();
  markLampStop(db,link.owner_id,link.device_id,now);
  db.prepare('UPDATE lamp_devices SET manual_override=1 WHERE id=?').run(link.device_id);
  db.prepare(`UPDATE lamp_commands SET status='superseded' WHERE device_id=? AND ${live}`).run(link.device_id);
  db.prepare(`INSERT INTO lamp_commands(id,owner_id,device_id,origin,scene,brightness,color_temperature_k,basis_kind,
    base_brightness,status,issued_at,expires_at,acknowledged_at) VALUES(?,?,?,'manual','manual',?,?,'manual',?,'acknowledged',?,?,?)`)
    .run(id,link.owner_id,link.device_id,brightness,colorTemperatureK,brightness,at,at,at);
  db.prepare('INSERT INTO lamp_knob_operations(owner_id,device_id,operation_id,command_id) VALUES(?,?,?,?)')
    .run(link.owner_id,link.device_id,operationId,id);
  db.prepare('UPDATE lamp_links SET manual_operation_id=? WHERE device_id=?').run(operationId,link.device_id);
  event(db,link,'acknowledged',at,id);
  return {ok:true,id};
}

function resume(db, link, operationId, now) {
  if (operationId !== link.manual_operation_id) reject(409,'stale_override','只可解除本次旋钮接管。');
  if (db.prepare('UPDATE lamp_devices SET manual_override=0 WHERE id=? AND manual_override=1').run(link.device_id).changes)
    event(db,link,'resumed',iso(now));
  return {ok:true};
}

export function lampDeviceRequest(db, action, authorization, body, stamp) {
  if (!Object.hasOwn(shape,action)) problem(404,'设备操作不存在。');
  const fields = action === 'ack' && Object.hasOwn(body,'appliedAt') ? [...shape.ack,'appliedAt'] : shape[action];
  exact(body,fields);
  db.exec('BEGIN IMMEDIATE');
  try {
    const now = stamp ?? Date.now();
    let result;
    if (action === 'pair') result = redeem(db,body.pairCode,now);
    else {
      const link = requireCredential(db,authorization);
      if (action === 'connect') result = connect(db,link,now);
      else {
        requireSession(db,link,body.sessionId,now);
        if (Object.hasOwn(body,'operationId') && (typeof body.operationId !== 'string' || !operationPattern.test(body.operationId)))
          problem(400,'旋钮操作编号无效。');
        switch (action) {
          case 'poll': result = poll(db,link,now); break;
          case 'check': result = check(db,link,body.id,now); break;
          case 'ack': result = ack(db,link,body,now); break;
          case 'report': result = acceptReport(db,link,loadCommand(db,link,body.id),body.appliedAt,now); break;
          case 'manual': result = manual(db,link,body,now); break;
          case 'resume': result = resume(db,link,body.operationId,now); break;
        }
        db.prepare('UPDATE lamp_links SET last_seen_at=? WHERE device_id=?').run(iso(now),link.device_id);
      }
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
