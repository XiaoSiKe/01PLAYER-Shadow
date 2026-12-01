import { randomUUID } from 'node:crypto';
import { problem } from './domain-common.mjs';
import { lampLinkState, lampPaired, markLampStop } from './lamp-connection.mjs';

const presets = {
  focus: { brightness: 75, colorTemperatureK: 4500 },
  relax: { brightness: 35, colorTemperatureK: 3000 },
  night: { brightness: 8, colorTemperatureK: 2700 },
  off: { brightness: 0, colorTemperatureK: 2700 },
};
const commandLifetimeMs = 60_000;
const sampleLifetimeMs = 300_000;
const live = "status IN ('pending','delivered')";
const fields = {
  bind: [], grants: ['deviceId','telemetry','control'], telemetry: ['deviceId','source','lux','observedAt'],
  scene: ['deviceId','scene'], manual: ['deviceId','brightness','colorTemperatureK'],
  deliver: ['deviceId','id','source'], ack: ['deviceId','id','source'], resume: ['deviceId'], unbind: ['deviceId'],
};

function event(db, device, kind, at, commandId = null) {
  db.prepare('INSERT INTO lamp_events(owner_id,device_id,kind,at,command_id) VALUES(?,?,?,?,?)')
    .run(device.owner_id, device.id, kind, at, commandId);
}

const receiptTime = "(SELECT at FROM lamp_events WHERE command_id=lamp_commands.id AND kind='acknowledged') AS receivedAt";
const lightingColumns = `scene,brightness,color_temperature_k AS colorTemperatureK,
  basis_kind AS kind,base_brightness AS baseBrightness,sample_lux AS lux,sample_at AS observedAt`;

function withBasis({ kind, baseBrightness, lux, observedAt, ...row }) {
  return { ...row, basis: { kind, baseBrightness, adjustment: row.brightness - baseBrightness, lux, observedAt } };
}

export function lampState(db, owner, now = Date.now(), { fullHistory = false } = {}) {
  const state = { protocolVersion: 1, scenes: Object.keys(presets), device: null, commands: [], events: [] };
  const device = db.prepare('SELECT * FROM lamp_devices WHERE owner_id=?').get(owner);
  if (!device) return state;
  const link = lampLinkState(db,owner,device.id,now);
  const report = db.prepare(`SELECT id,${lightingColumns},acknowledged_at AS reportedAt,${receiptTime},
    CASE WHEN EXISTS(SELECT 1 FROM lamp_link_deliveries WHERE command_id=lamp_commands.id)
      OR EXISTS(SELECT 1 FROM lamp_knob_operations WHERE command_id=lamp_commands.id) THEN 'device' ELSE 'simulator' END AS source
    FROM lamp_commands WHERE owner_id=? AND status='acknowledged' AND (?=0 OR source='device')
    ORDER BY acknowledged_at DESC,rowid DESC LIMIT 1`).get(owner,+link.paired);
  state.device = {
    id: device.id, kind: 'virtual', link, grants: { telemetry: !!device.telemetry_since, control: !!device.control_granted },
    manualOverride: !!device.manual_override, reported: report ? withBasis(report) : null,
    telemetry: device.last_observed_at
      ? { lux: device.last_lux, observedAt: device.last_observed_at, source: 'simulator' } : null,
  };
  state.commands = db.prepare(`SELECT id,origin,${lightingColumns},issued_at AS issuedAt,expires_at AS expiresAt,
    d.checked_at AS checkedAt,d.interrupted_at AS stoppedAt,
    CASE WHEN d.checked_at IS NOT NULL THEN min(expires_at,COALESCE(d.interrupted_at,expires_at)) END AS authorizationEndsAt,
    acknowledged_at AS acknowledgedAt,${receiptTime}, CASE WHEN ${live} AND expires_at<=? THEN 'expired' ELSE status END AS status
    FROM lamp_commands LEFT JOIN lamp_link_deliveries d ON d.command_id=lamp_commands.id
    WHERE lamp_commands.owner_id=? ORDER BY issued_at DESC,lamp_commands.rowid DESC LIMIT ?`)
    .all(new Date(now).toISOString(), owner, fullHistory ? -1 : 20).map(withBasis);
  state.events = db.prepare('SELECT kind,at,command_id AS commandId FROM lamp_events WHERE owner_id=? ORDER BY seq DESC LIMIT ?')
    .all(owner, fullHistory ? -1 : 30);
  return state;
}

// Only the inner command crosses a future bridge-to-device transport.
export function lampOutput(db, owner, deviceId, now = Date.now()) {
  const device = db.prepare('SELECT * FROM lamp_devices WHERE owner_id=? AND id=?').get(owner, deviceId);
  if (!device) problem(404, '当前账号没有绑定这盏台灯。');
  if (lampPaired(db,owner,deviceId)) problem(403,'请从已配对设备领取灯光指令。');
  requireControl(device);
  const command = db.prepare(`SELECT id,device_id AS deviceId,brightness,color_temperature_k AS colorTemperatureK,expires_at AS expiresAt
    FROM lamp_commands WHERE owner_id=? AND device_id=? AND status='delivered' AND expires_at>?`)
    .get(owner, deviceId, new Date(now).toISOString());
  return { protocolVersion: 1, command: command || null };
}

function requireControl(device) {
  if (!device.control_granted) problem(403, '请先授予这盏虚拟台灯控制权限。');
}

function changeGrants(db, device, body, at) {
  const supplied=['control','telemetry'].filter(field=>Object.hasOwn(body,field));
  if (!supplied.length || supplied.some(field=>typeof body[field]!=='boolean')) problem(400, '请选择要变更的授权。');
  const control=body.control ?? !!device.control_granted;
  const telemetry=body.telemetry ?? !!device.telemetry_since;
  if (control === !!device.control_granted && telemetry === !!device.telemetry_since) return;
  const since = telemetry ? device.telemetry_since || at : null;
  if (device.control_granted && !control) markLampStop(db,device.owner_id,device.id,Date.parse(at));
  else if (device.telemetry_since && !since) markLampStop(db,device.owner_id,device.id,Date.parse(at),true);
  db.prepare(`UPDATE lamp_devices SET control_granted=?,telemetry_since=?,last_lux=?,last_observed_at=? WHERE owner_id=?`)
    .run(+control, since, since ? device.last_lux : null, since ? device.last_observed_at : null, device.owner_id);
  if (!control) db.prepare(`UPDATE lamp_commands SET status='revoked' WHERE owner_id=? AND ${live}`).run(device.owner_id);
  if (!since && device.telemetry_since) {
    db.prepare(`UPDATE lamp_commands SET status='revoked' WHERE owner_id=? AND basis_kind='ambient' AND ${live}`).run(device.owner_id);
    db.prepare('UPDATE lamp_commands SET sample_lux=NULL,sample_at=NULL WHERE owner_id=? AND sample_at IS NOT NULL').run(device.owner_id);
    db.prepare("DELETE FROM lamp_events WHERE owner_id=? AND kind='telemetry'").run(device.owner_id);
  }
  event(db, device, 'grants', at);
}

function recordSample(db, device, { lux, observedAt }, at, now) {
  if (!device.telemetry_since) problem(403, '请先授予这盏虚拟台灯照度读取权限。');
  if (!Number.isFinite(lux) || lux < 0 || lux > 200000) problem(400, '照度必须是 0 至 200000 之间的勒克斯数值。');
  const ms = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== observedAt || ms > now || ms < now - sampleLifetimeMs)
    problem(400, '采样时间须为最近五分钟内的 UTC 毫秒时间戳。');
  if (observedAt < device.telemetry_since) problem(409, '照度采样早于本次授权。');
  if (device.last_observed_at && observedAt <= device.last_observed_at) {
    if (observedAt === device.last_observed_at && lux === device.last_lux) return;
    problem(409, '照度采样与已有记录冲突或早于最新记录。');
  }
  db.prepare('UPDATE lamp_devices SET last_lux=?,last_observed_at=? WHERE owner_id=?').run(lux, observedAt, device.owner_id);
  event(db, device, 'telemetry', at);
}

function issue(db, device, action, body, at, now) {
  requireControl(device);
  let scene, settings;
  if (action === 'manual') {
    if (!Number.isInteger(body.brightness) || body.brightness < 0 || body.brightness > 100 ||
        !Number.isInteger(body.colorTemperatureK) || body.colorTemperatureK < 2700 || body.colorTemperatureK > 6500)
      problem(400, '亮度须为 0 至 100 的整数，色温须在 2700 至 6500 K 之间。');
    scene = 'manual';
    settings = body;
    db.prepare('UPDATE lamp_devices SET manual_override=1 WHERE owner_id=?').run(device.owner_id);
  } else {
    if (device.manual_override) problem(409, '玩家正在手动控制，请先解除手动覆盖。');
    if (typeof body.scene !== 'string' || !Object.hasOwn(presets, body.scene)) problem(400, '台灯不支持这个场景。');
    scene = body.scene;
    settings = presets[scene];
  }
  const useSample = scene === 'focus' && device.telemetry_since && device.last_observed_at &&
    now - Date.parse(device.last_observed_at) <= sampleLifetimeMs && device.last_observed_at <= at;
  const lux = useSample ? device.last_lux : null;
  let brightness = settings.brightness;
  if (useSample && lux <= 100) brightness += 10;
  if (useSample && lux >= 500) brightness -= 15;
  markLampStop(db,device.owner_id,device.id,now);
  db.prepare(`UPDATE lamp_commands SET status='superseded' WHERE owner_id=? AND ${live}`).run(device.owner_id);
  const id = randomUUID();
  const origin = action === 'manual' ? 'manual' : 'shadow';
  const basisKind = useSample ? 'ambient' : origin === 'manual' ? 'manual' : 'preset';
  db.prepare(`INSERT INTO lamp_commands(id,owner_id,device_id,origin,scene,brightness,color_temperature_k,basis_kind,
      base_brightness,sample_lux,sample_at,status,issued_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(id, device.owner_id, device.id, origin, scene, brightness,
      settings.colorTemperatureK, basisKind, settings.brightness, lux, useSample ? device.last_observed_at : null,
      at, new Date(now + commandLifetimeMs).toISOString());
  event(db, device, 'queued', at, id);
  return { ok: true, id };
}

function receive(db, device, action, id, at) {
  requireControl(device);
  if (typeof id !== 'string' || id.length !== 36) problem(400, '请输入有效的台灯命令编号。');
  const row = db.prepare('SELECT status FROM lamp_commands WHERE owner_id=? AND device_id=? AND id=?').get(device.owner_id,device.id,id);
  if (!row) problem(404, '这盏台灯没有该命令。');
  if (row.status === 'acknowledged') return { ok: true, id };
  if (row.status !== 'pending' && row.status !== 'delivered') problem(409, '这条命令已失效。');
  if (row.status === 'pending') {
    db.prepare("UPDATE lamp_commands SET status='delivered' WHERE owner_id=? AND id=?").run(device.owner_id,id);
    event(db, device, 'delivered', at, id);
  }
  if (action === 'ack') {
    db.prepare("UPDATE lamp_commands SET status='acknowledged',acknowledged_at=? WHERE owner_id=? AND id=?").run(at,device.owner_id,id);
    event(db, device, 'acknowledged', at, id);
  }
  return { ok: true, id };
}

export function checkLampSimulatorAccess(db,owner,action,deviceId) {
  if (['deliver','ack','manual','resume'].includes(action) && typeof deviceId === 'string' && lampPaired(db,owner,deviceId))
    problem(403,'请从已配对设备操作旋钮或回报执行结果。');
}

// Called by the authenticated API inside its existing idempotent write transaction.
export function lampAction(db, owner, action, body, now = Date.now()) {
  if (!Object.hasOwn(fields, action)) problem(404, '台灯操作不存在。');
  const required=action==='grants' ? ['deviceId'] : fields[action];
  if (Object.keys(body).some(key => !fields[action].includes(key)) || required.some(key => !Object.hasOwn(body, key)))
    problem(400, '台灯请求字段不符合 v1 契约。');
  const at = new Date(now).toISOString();
  const device = db.prepare('SELECT * FROM lamp_devices WHERE owner_id=?').get(owner);
  if (action === 'bind') {
    if (device) return { ok: true, id: device.id };
    const id = randomUUID();
    db.prepare('INSERT INTO lamp_devices(owner_id,id,bound_at) VALUES(?,?,?)').run(owner,id,at);
    event(db, { owner_id: owner, id }, 'bound', at);
    return { ok: true, id };
  }
  if (!device || device.id !== body.deviceId) problem(404, '当前账号没有绑定这盏台灯。');
  checkLampSimulatorAccess(db,owner,action,device.id);
  if (Object.hasOwn(body, 'source') && body.source !== 'simulator') problem(400, '此绑定只接受虚拟设备模拟数据。');
  db.prepare(`UPDATE lamp_commands SET status='expired' WHERE owner_id=? AND ${live} AND expires_at<=?`).run(owner,at);
  switch (action) {
    case 'grants': changeGrants(db, device, body, at); break;
    case 'telemetry': recordSample(db, device, body, at, now); break;
    case 'scene':
    case 'manual': return issue(db, device, action, body, at, now);
    case 'deliver':
    case 'ack': return receive(db, device, action, body.id, at);
    case 'resume':
      requireControl(device);
      if (device.manual_override) {
        db.prepare('UPDATE lamp_devices SET manual_override=0 WHERE owner_id=?').run(owner);
        db.prepare(`UPDATE lamp_commands SET status='superseded' WHERE owner_id=? AND origin='manual' AND ${live}`).run(owner);
        event(db, device, 'resumed', at);
      }
      break;
    case 'unbind': db.prepare('DELETE FROM lamp_devices WHERE owner_id=?').run(owner); break;
  }
  return { ok: true };
}
