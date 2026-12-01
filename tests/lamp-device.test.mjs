import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { lampAction, lampOutput, lampState } from '../server/lamp-device.mjs';

function rig(t, path = ':memory:') {
  const db = openStore(path);
  t.after(() => db.close());
  ensurePlayer(db, 'alice');
  const start = Date.parse('2026-11-30T08:00:00.000Z');
  let now = start;
  function write(action, body, key = randomUUID()) {
    return command(db, 'alice', key, { route: 'lamp/' + action, body }, () => lampAction(db, 'alice', action, body, now));
  }
  const { id: deviceId } = write('bind', {});
  return {
    deviceId, start, db, state: () => lampState(db, 'alice', now),
    output: () => lampOutput(db, 'alice', deviceId, now).command,
    tick: ms => { now += ms; },
    send: (action, body = {}, key) => write(action, { deviceId, ...body }, key),
    sample: lux => write('telemetry', { deviceId, source: 'simulator', lux, observedAt: new Date(now).toISOString() }),
  };
}

const both = { telemetry: true, control: true };
const fromSimulator = id => ({ id, source: 'simulator' });
const status = expected => error => error.status === expected;

test('另一页面单独更改传感授权时，保留刚撤销的控制权限', t => {
  const r=rig(t);
  r.send('grants',both);
  r.send('grants',{control:false});
  r.send('grants',{telemetry:false});
  r.send('grants',{telemetry:true});
  assert.deepEqual(r.state().device.grants,{control:false,telemetry:true});
  assert.throws(()=>r.send('scene',{scene:'focus'}),status(403));
  assert.throws(()=>r.send('grants',{}),status(400));
});

test('有界照度补偿只使用获准的新鲜模拟照度，命令须等回执，重发只产生一次状态变更', t => {
  const r = rig(t);
  assert.deepEqual(r.state().device.grants, { telemetry: false, control: false });
  assert.throws(() => r.sample(50), status(403));
  assert.throws(() => r.send('scene', { scene: 'focus' }), status(403));
  r.send('grants', both);
  for (const [lux, brightness] of [[null,75], [100,85], [310,75], [500,60], [200000,60]]) {
    r.tick(1);
    if (lux !== null) r.sample(lux);
    const { id } = r.send('scene', { scene: 'focus' }, 'scene-' + lux);
    assert.equal(r.send('scene', { scene: 'focus' }, 'scene-' + lux).id, id);
    assert.throws(() => r.send('scene', { scene: 'night' }, 'scene-' + lux), status(409));
    const issued = r.state().commands[0];
    assert.equal(issued.id, id);
    assert.equal(issued.brightness, brightness);
    assert.equal(issued.basis.kind, lux === null ? 'preset' : 'ambient');
    assert.equal(issued.basis.adjustment, brightness - 75);
    assert.equal(issued.basis.lux, lux);
    assert.equal(r.output(), null);
    assert.notEqual(r.state().device.reported?.id, id);
    r.send('deliver', fromSimulator(id));
    r.send('deliver', fromSimulator(id));
    assert.deepEqual({ ...r.output() }, { id, deviceId: r.deviceId, brightness, colorTemperatureK: 4500, expiresAt: issued.expiresAt });
    r.send('ack', fromSimulator(id));
    r.send('ack', fromSimulator(id));
    assert.equal(r.output(), null);
    assert.equal(r.state().device.reported.id, id);
    assert.deepEqual(r.state().device.reported.basis, issued.basis);
    const events = r.state().events.filter(x => x.commandId === id).map(x => x.kind);
    assert.deepEqual(events, ['acknowledged','delivered','queued']);
  }
  r.tick(300_001);
  r.send('scene', { scene: 'focus' });
  assert.equal(r.state().commands[0].brightness, 75);
  assert.equal(r.state().commands[0].basis.kind, 'preset');
  r.send('scene', { scene: 'relax' });
  assert.equal(r.state().commands[0].brightness, 35);
});

test('采样有时间、来源、范围和字段白名单，撤读后清除照度和旧授权下的迟到样本', t => {
  const r = rig(t);
  r.send('grants', both);
  const at = delta => new Date(r.start + delta).toISOString();
  const sample = { source: 'simulator', lux: 0, observedAt: at(0) };
  for (const invalid of [
    { source: 'hardware' }, { lux: -1 }, { lux: '300' }, { lux: false }, { lux: 200001 },
    { observedAt: 'yesterday' }, { observedAt: at(1) }, { observedAt: at(-300001) },
    { observedAt: '2026-11-30' }, { observedAt: {} }, { title: 'private text' },
  ]) assert.throws(() => r.send('telemetry', { ...sample, ...invalid }), status(400));
  assert.throws(() => r.send('telemetry', { ...sample, observedAt: at(-1) }), status(409));
  r.send('telemetry', sample);
  r.send('telemetry', sample);
  assert.equal(r.state().events.filter(x => x.kind === 'telemetry').length, 1);
  assert.throws(() => r.send('telemetry', { ...sample, lux: 10 }), status(409));
  r.tick(1);
  r.sample(100.5);
  assert.throws(() => r.send('telemetry', sample), status(409));
  const id = r.send('scene', { scene: 'focus' }).id;
  r.send('ack', fromSimulator(id));
  const open = r.send('scene', { scene: 'focus' }).id;
  r.send('deliver', fromSimulator(open));
  r.send('grants', { ...both, telemetry: false });
  const cleared = r.state();
  assert.equal(cleared.device.telemetry, null);
  assert.equal(cleared.device.reported.basis.lux, null);
  assert.equal(cleared.commands[0].basis.observedAt, null);
  assert.equal(cleared.commands[0].status, 'revoked');
  assert.equal(r.output(), null);
  assert.throws(() => r.send('ack', fromSimulator(open)), status(409));
  assert.equal(cleared.events.filter(x => x.kind === 'telemetry').length, 0);
  r.tick(1);
  r.send('grants', both);
  assert.throws(() => r.send('telemetry', { ...sample, observedAt: at(1) }), status(409));
  assert.equal(r.state().device.telemetry, null);
  r.sample(20);
  assert.equal(r.state().device.telemetry.lux, 20);
});

test('手动命令取代在途灯光并保持优先，失效或撤权的命令无法再报告成功', t => {
  const r = rig(t);
  r.send('grants', both);
  const initial = r.send('scene', { scene: 'night' }).id;
  r.send('deliver', fromSimulator(initial));
  assert.throws(() => r.send('manual', { brightness: -1, colorTemperatureK: 2700 }), status(400));
  assert.throws(() => r.send('manual', { brightness: 10, colorTemperatureK: 6501 }), status(400));
  assert.equal(r.state().device.manualOverride, false);
  const manual = r.send('manual', { brightness: 25, colorTemperatureK: 3100 }).id;
  assert.equal(r.state().device.manualOverride, true);
  assert.equal(r.output(), null);
  assert.throws(() => r.send('ack', fromSimulator(initial)), status(409));
  assert.throws(() => r.send('scene', { scene: 'focus' }), status(409));
  r.send('ack', fromSimulator(manual));
  const reported = r.state().device.reported;
  assert.equal(reported.brightness, 25);
  assert.equal(reported.basis.kind, 'manual');
  r.send('resume');
  const stale = r.send('scene', { scene: 'focus' }).id;
  r.send('deliver', fromSimulator(stale));
  r.tick(60_000);
  assert.equal(r.output(), null);
  assert.equal(r.state().commands[0].status, 'expired');
  assert.throws(() => r.send('ack', fromSimulator(stale)), status(409));
  const revoked = r.send('scene', { scene: 'off' }).id;
  r.send('deliver', fromSimulator(revoked));
  r.send('grants', { ...both, control: false });
  assert.equal(r.state().commands[0].status, 'revoked');
  assert.throws(() => r.output(), status(403));
  assert.throws(() => r.send('ack', fromSimulator(revoked)), status(403));
  r.send('grants', both);
  assert.throws(() => r.send('ack', fromSimulator(revoked)), status(409));
  assert.deepEqual(r.state().device.reported, reported);
});

test('重开 SQLite 仍能找到在途命令、覆盖模式与幂等回执', t => {
  const dir = mkdtempSync(join(tmpdir(), '01player-lamp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'lamp.sqlite');
  let db = openStore(path);
  t.after(() => db.close());
  ensurePlayer(db, 'restart');
  const write = (action, body, key = randomUUID()) => command(db, 'restart', key, { route: 'lamp/' + action, body },
    () => lampAction(db, 'restart', action, body));
  const deviceId = write('bind', {}).id;
  write('grants', { deviceId, ...both });
  const body = { deviceId, brightness: 30, colorTemperatureK: 3800 };
  const id = write('manual', body, 'reconnect').id;
  db.close();
  db = openStore(path);
  assert.equal(lampState(db, 'restart').device.manualOverride, true);
  assert.deepEqual(write('manual', body, 'reconnect'), { ok: true, id, replayed: true });
  write('ack', { deviceId, ...fromSimulator(id) });
  assert.equal(lampState(db, 'restart').device.reported.brightness, 30);
});

test('正常玩家 API 隔离账号、登录状态、导出以及重绑前的桥请求', async t => {
  const dir = mkdtempSync(join(tmpdir(), '01player-lamp-api-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir } });
  const server = createServer((req,res) => suite.handle(req,res, () => { res.writeHead(404); res.end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    suite.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  function client() {
    let cookie = '';
    return async (route, body, expected = 200, extraHeaders = {}) => {
      const response = await fetch(origin + (route === 'register' ? '/api/community/register' : '/api/player/v1/' + route), {
        method: body ? 'POST' : 'GET',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Community-Request': '1',
          'X-Player-Request': '1', 'Idempotency-Key': randomUUID(), ...extraHeaders },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      const data = await response.json();
      assert.equal(response.status, expected, JSON.stringify(data));
      return data;
    };
  }
  const alice = client(), bob = client(), guest = client();
  await guest('lamp/state', undefined, 401);
  await guest('lamp/bind', {}, 401);
  for (const [call,name] of [[alice,'Alice'], [bob,'Bobby']])
    await call('register', { name, email: name + '@fixture.test', password: 'lamp-fixture-strong-password' });
  await alice('lamp/bind', {}, 403, { Origin: 'https://wrong.test' });
  await alice('lamp/bind', {}, 400, { 'Idempotency-Key': '' });
  const deviceId = (await alice('lamp/bind', {})).id;
  assert.equal((await alice('lamp/bind', {})).id, deviceId);
  await alice('lamp/grants', { deviceId, ...both });
  await alice('lamp/scene', { deviceId, scene: 'private journal title' }, 400);
  await alice('lamp/scene', { deviceId, scene: 'focus', notes: 'private task' }, 400);
  await alice('lamp/scene', { deviceId, scene: '__proto__' }, 400);
  const { id } = await alice('lamp/scene', { deviceId, scene: 'focus' });
  await alice('lamp/deliver', { deviceId, ...fromSimulator(id) });
  const downstream = await alice('lamp/output?deviceId=' + deviceId);
  assert.deepEqual(Object.keys(downstream.command).sort(), ['brightness','colorTemperatureK','deviceId','expiresAt','id']);
  assert.equal((await alice('export')).records.lamp.commands[0].id, id);
  assert.equal((await bob('lamp/state')).device, null);
  assert.equal((await bob('export')).records.lamp.events.length, 0);
  const second = (await bob('lamp/bind', {})).id;
  await bob('lamp/grants', { deviceId: second, ...both });
  await bob('lamp/output?deviceId=' + deviceId, undefined, 404);
  await bob('lamp/deliver', { deviceId, ...fromSimulator(id) }, 404);
  await bob('lamp/ack', { deviceId: second, ...fromSimulator(id) }, 404);
  await bob('lamp/unbind', { deviceId }, 404);
  await alice('lamp/state', undefined, 401, { 'X-Player-Identity': 'stale-account' });
  await alice('lamp/unbind', { deviceId });
  assert.equal((await alice('export')).records.lamp.events.length, 0);
  const newDevice = (await alice('lamp/bind', {})).id;
  assert.notEqual(newDevice, deviceId);
  await alice('lamp/grants', { deviceId: newDevice, ...both });
  await alice('lamp/telemetry', { deviceId, lux: 1, observedAt: new Date().toISOString(), source: 'simulator' }, 404);
  await alice('lamp/ack', { deviceId: newDevice, ...fromSimulator(id) }, 404);
  assert.deepEqual(suite.db.prepare('PRAGMA foreign_key_check').all(), []);
});
