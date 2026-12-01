import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createSuite } from '../server/api.mjs';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { lampAction } from '../server/lamp-device.mjs';
import { issueLampPairCode, lampDeviceRequest, resetLampConnections } from '../server/lamp-link.mjs';
import { changeLampSchedule, isLampScheduleCommandCurrent, lampScheduleState, recoverLampSchedules, tickLampSchedules } from '../server/lamp-schedules.mjs';
import { changeRhythm, rhythmSettings, rhythmState } from '../server/rhythm.mjs';

const iso = stamp => new Date(stamp).toISOString();
const status = expected => error => error.status === expected;

function fixture(t, { file = ':memory:', paired = true } = {}) {
  const owner = 'fixture';
  const zone = 'Asia/Shanghai';
  const start = Date.parse('2026-11-30T14:50:00.000Z');
  let db = openStore(file);
  let now = start, token, sessionId;
  t.after(() => db.close());
  ensurePlayer(db, owner, { timezone: zone });
  const write = (route, body, fn, key = randomUUID()) => command(db,owner,key,{route,body},fn);
  const lamp = (action, body) => write('lamp/'+action,body,() => lampAction(db,owner,action,body,now));
  const deviceId = lamp('bind',{}).id;
  lamp('grants',{deviceId,control:true});
  const settings = (patch = {}) => {
    const body = { ...rhythmSettings(db,owner), enabled:true, wakeTime:'07:00', sleepMinutes:420, ...patch };
    return write('rhythm/settings',body,() => changeRhythm(db,owner,'settings',body));
  };
  settings();
  const plan = () => rhythmState(db,owner,zone,{stamp:now}).plan;
  const original = plan();
  const provenance = {windDownAt:original.windDownAt,wakeDate:original.date,timezone:zone};
  const dev = (action, body = {}) => lampDeviceRequest(db,action,'Bearer '+token,{sessionId,...body},now);
  const connect = () => { sessionId = lampDeviceRequest(db,'connect','Bearer '+token,{},now).sessionId; };
  const pair = () => {
    const {pairCode} = issueLampPairCode(db,Buffer.alloc(32,1),owner,randomUUID(),{deviceId},now);
    token = lampDeviceRequest(db,'pair',null,{pairCode},now).token;
  };
  if (paired) { pair(); connect(); }
  const change = (action, body, key) => write('lamp/'+action,body,() => changeLampSchedule(db,owner,action,body,{now}),key);
  const state = () => lampScheduleState(db,owner,deviceId);
  const arm = (after, patch={}, key) => change('schedule',{deviceId,expectedRevision:state().schedule?.revision ?? 0,
    dueAt:iso(now+after),...provenance,...patch},key);
  return {
    get db() { return db; }, get now() { return now; }, start, owner, deviceId, provenance, state, change, arm, pair, connect, dev, settings, plan,
    advance: ms => { now += ms; },
    run: () => tickLampSchedules(db,now),
    lamp: (action, body = {}) => lamp(action,{deviceId,...body}),
    cancel: revision => change('cancel-schedule',{deviceId,expectedRevision:revision ?? state().schedule?.revision ?? 0}),
    restart: () => { db.close(); db = openStore(file); resetLampConnections(db,now); recoverLampSchedules(db,now); },
  };
}

test('当前作息需要本人确认和设备配对，拒绝过时的作息、版本和跨账号请求', t => {
  const f = fixture(t,{paired:false});
  assert.deepEqual(f.state(),{schedule:null,history:[]});
  assert.throws(() => f.arm(1000),status(409));
  f.pair();
  assert.throws(() => f.arm(-1),status(400));
  assert.throws(() => f.arm(1000,{timezone:'UTC'}),status(409));
  assert.throws(() => f.arm(1000,{wakeDate:'1900-01-01'}),status(409));
  assert.throws(() => f.arm(1000,{windDownAt:iso(f.now)}),status(409));
  assert.throws(() => f.arm(1000,{dueAt:f.plan().wakeAt}),status(400));
  assert.throws(() => f.arm(1000,{notes:'fixture'}),status(400));
  ensurePlayer(f.db,'other');
  assert.throws(() => lampScheduleState(f.db,'other',f.deviceId),status(404));
  assert.throws(() => changeLampSchedule(f.db,'other','schedule',{deviceId:f.deviceId,expectedRevision:0,dueAt:iso(f.now+1000)}),status(404));
  const one = f.arm(2000);
  assert.throws(() => f.arm(4000,{expectedRevision:0}),status(409));
  assert.equal(f.state().schedule.windDownAt,f.provenance.windDownAt);
  const two = f.arm(6000);
  assert.deepEqual(f.state().history.map(x=>x.status),['armed','rescheduled']);
  assert.throws(() => f.cancel(one.version),status(409));
  const three = f.cancel(two.version);
  assert.equal(f.state().schedule.revision,three.version);
  assert.throws(() => f.arm(8000,{expectedRevision:0}),status(409));
  assert.throws(() => f.cancel(two.version),status(409));
  f.advance(6100); f.run();
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM lamp_commands').get().n,0);
  const body = {deviceId:f.deviceId,expectedRevision:three.version,dueAt:iso(f.now+5000)};
  const key = randomUUID();
  const next = f.change('schedule',body,key);
  assert.deepEqual(f.change('schedule',body,key),{...next,replayed:true});
  f.settings({wakeTime:'08:30'});
  assert.equal(f.state().schedule.windDownAt,f.provenance.windDownAt);
  assert.notEqual(f.plan().windDownAt,f.state().schedule.windDownAt);
});

test('调度到点只排入一条命令，以同一命令号区分下发、领取和真实回执', t => {
  const f = fixture(t);
  const armed = f.arm(1400);
  f.advance(1399); f.run();
  assert.equal(f.dev('poll').command,null);
  f.advance(1); f.run(); f.run();
  const queued = f.state().schedule;
  assert.equal(queued.status,'queued');
  assert.ok(queued.revision > armed.version);
  assert.equal(queued.queuedAt,iso(f.now));
  assert.equal(queued.appliedAt,null);
  const {command:c} = f.dev('poll');
  assert.deepEqual(c,{id:queued.commandId,deviceId:f.deviceId,brightness:35,colorTemperatureK:3000,expiresAt:iso(f.now+2000)});
  assert.equal(f.dev('poll').command.id,c.id);
  assert.equal(f.state().schedule.status,'queued');
  assert.throws(() => f.cancel(armed.version),status(409));
  assert.equal(f.dev('check',{id:c.id}).command.id,c.id);
  f.advance(35);
  f.dev('ack',{id:c.id}); f.dev('ack',{id:c.id}); f.run();
  assert.equal(f.state().schedule.status,'applied');
  assert.equal(f.state().schedule.appliedAt,iso(f.now));
  assert.equal(f.dev('poll').command,null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM lamp_commands').get().n,1);
});

test('手动接管、撤控、本人取消、改期和停用作息即刻阻止在途命令，恢复后不会补发', t => {
  const f = fixture(t);
  for (const operation of ['cancel','reschedule','manual','revoke','disable','clear']) {
    f.arm(300);
    f.advance(300); f.run();
    const id = f.dev('poll').command.id;
    if (operation !== 'cancel' && operation !== 'reschedule') assert.equal(f.dev('check',{id}).command.id,id);
    if (operation === 'cancel') f.cancel();
    if (operation === 'reschedule') f.arm(50);
    if (operation === 'manual') f.dev('manual',{operationId:'knob-1',brightness:20,colorTemperatureK:2900});
    if (operation === 'revoke') f.lamp('grants',{control:false});
    if (operation === 'disable') f.settings({enabled:false});
    if (operation === 'clear') changeRhythm(f.db,f.owner,'clear',{version:rhythmSettings(f.db,f.owner).version});
    assert.equal(isLampScheduleCommandCurrent(f.db,f.owner,f.deviceId,id,f.now),false);
    assert.equal(f.dev('check',{id}).command,null);
    assert.throws(() => f.dev('ack',{id}),status(409));
    if (operation === 'reschedule') f.cancel();
    if (operation === 'manual') {
      assert.equal(f.state().schedule.status,'manual');
      assert.throws(() => f.arm(200),status(409));
      f.dev('resume',{operationId:'knob-1'});
    }
    if (operation === 'revoke') f.lamp('grants',{control:true});
    if (operation === 'disable' || operation === 'clear') f.settings();
    assert.equal(f.dev('check',{id}).command,null);
    assert.equal(f.dev('poll').command,null);
    assert.equal(f.state().history.find(row=>row.commandId===id).appliedAt,null);
  }
  f.arm(300);
  f.lamp('unbind');
  f.advance(300); f.run();
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM lamp_schedules').get().n,0);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('最终核验已发出时拒绝取消和改期，到期或回执后用最新版本重新确认', t => {
  const f = fixture(t);
  f.arm(100);
  f.advance(100); f.run();
  const id = f.dev('poll').command.id;
  // The transaction granting execution has committed. Hold the response until
  // after both player requests, as when transport to the lamp is delayed.
  const responseInFlight = f.dev('check',{id});
  const queued = f.state().schedule;
  f.advance(100);
  assert.throws(() => f.cancel(queued.revision),error=>error.status===409 && error.message.includes('执行窗口'));
  assert.throws(() => f.arm(6000),error=>error.status===409 && error.message.includes('执行窗口'));
  assert.deepEqual(f.state().schedule,queued);
  assert.equal(responseInFlight.command.id,id);
  f.dev('ack',{id});
  assert.equal(f.state().schedule.status,'applied');
  assert.throws(() => f.arm(100,{expectedRevision:queued.revision}),status(409));

  f.arm(500);
  f.advance(500); f.run();
  const secondId = f.dev('poll').command.id;
  f.dev('check',{id:secondId}); f.advance(1);
  const actualApply = iso(f.now);
  f.advance(1999); f.run();
  const expired = f.state().schedule;
  assert.equal(expired.status,'missed');
  const fresh = f.arm(1000);
  assert.equal(f.dev('check',{id:secondId}).command,null);
  f.dev('report',{id:secondId,appliedAt:actualApply});
  const history = f.state().history;
  assert.equal(history[0].revision,fresh.version);
  assert.equal(history[0].status,'armed');
  assert.equal(history[1].appliedAt,actualApply);
  assert.equal(history[1].reason,'expired');
  assert.equal(new Set(history.map(row=>row.confirmationRevision)).size,history.length);
});

test('离线、迟到、核验超时及到期后才重连的设备跳过本次，继续轮询不会追补', t => {
  const f = fixture(t);
  f.arm(11_000); f.advance(11_000); f.run();
  assert.equal(f.state().schedule.reason,'offline');
  f.connect();
  assert.equal(f.dev('poll').command,null);
  f.arm(50); f.advance(50+2000); f.run();
  assert.equal(f.state().schedule.reason,'late');
  f.arm(200); f.advance(201); f.connect(); f.run();
  assert.equal(f.state().schedule.reason,'offline');
  f.arm(500); f.advance(500); f.run();
  const id = f.dev('poll').command.id;
  f.advance(2000);
  assert.equal(f.dev('check',{id}).command,null);
  f.run();
  assert.equal(f.state().schedule.reason,'expired');
  assert.equal(f.state().schedule.appliedAt,null);
  f.connect();
  assert.equal(f.dev('poll').command,null);
});

test('核验后回执丢失，重连可补记此前执行时间，同时保留中断经过', t => {
  const f = fixture(t);
  f.arm(500); f.advance(500); f.run();
  const {id} = f.dev('poll').command;
  f.dev('check',{id}); f.advance(10);
  const appliedAt = iso(f.now);
  f.advance(15); f.connect();
  const stopped = f.state().schedule;
  assert.equal(stopped.status,'missed');
  assert.equal(stopped.appliedAt,null);
  assert.equal(f.dev('poll').command,null);
  f.dev('report',{id,appliedAt});
  assert.equal(f.state().schedule.status,'missed');
  assert.equal(f.state().schedule.appliedAt,appliedAt);
  assert.ok(f.state().schedule.revision > stopped.revision);
  assert.equal(f.dev('poll').command,null);
});

test('SQLite 重启保留尚未来到的安排，错过或正在下发的旧安排不再执行', t => {
  const dir = mkdtempSync(join(tmpdir(),'lamp-schedule-restart-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const f = fixture(t,{file:join(dir,'fixture.sqlite')});
  f.arm(500);
  f.advance(100); f.restart();
  assert.throws(() => f.dev('poll'),status(409));
  f.connect();
  assert.equal(f.state().schedule.status,'armed');
  f.advance(400); f.run();
  const id = f.dev('poll').command.id;
  f.restart(); f.connect();
  assert.equal(f.state().schedule.reason,'restart');
  assert.equal(f.dev('check',{id}).command,null);
  f.arm(500); f.advance(501); f.restart(); f.connect(); f.run();
  assert.equal(f.state().schedule.reason,'restart');
  assert.equal(f.dev('poll').command,null);
});

test('关闭玩家页面后的服务定时器独立执行，正常 HTTP 分别鉴权、回执、导出', async t => {
  const dir = mkdtempSync(join(tmpdir(),'lamp-schedule-api-'));
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir}});
  const server = createServer((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    suite.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const origin = 'http://127.0.0.1:'+server.address().port;
  function player() {
    let cookie='';
    return async (route,body,expected=200) => {
      const path = route==='register' ? '/api/community/register' : '/api/player/v1/'+route;
      const res = await fetch(origin+path,{
        method:body?'POST':'GET',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json',
          'X-Community-Request':'1','X-Player-Request':'1','Idempotency-Key':randomUUID(),'X-Player-Timezone':'UTC'},
        ...(body && {body:JSON.stringify(body)}),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      const result = await res.json();
      assert.equal(res.status,expected,JSON.stringify(result));
      return result;
    };
  }
  const alice=player(), bob=player(), guest=player();
  for (const [call,name] of [[alice,'Alice'],[bob,'Bobby']]) {
    await call('register',{name,email:name+'@fixture.test',password:'independent-lamp-fixture'});
  }
  const {id:deviceId} = await alice('lamp/bind',{});
  const read = 'lamp/schedule?deviceId='+deviceId;
  await guest(read,undefined,401);
  await bob(read,undefined,404);
  await alice('rhythm/settings',{version:0,enabled:true,wakeTime:'07:00',sleepMinutes:480});
  const {plan,timezone} = await alice('rhythm/state?wake=tomorrow');
  await alice('lamp/grants',{deviceId,control:true});
  const {pairCode} = await alice('lamp/pair-code',{deviceId});
  let token;
  async function link(action,body) {
    const res = await fetch(origin+'/api/lamp/v1/'+action,{
      method:'POST',headers:{'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},body:JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status,200,JSON.stringify(result));
    return result;
  }
  token = (await link('pair',{pairCode})).token;
  const {sessionId} = await link('connect',{});
  const make = (dueAt,expectedRevision) => ({deviceId,expectedRevision,dueAt,timezone,wakeDate:plan.date,windDownAt:plan.windDownAt});
  const first = await alice('lamp/schedule',make(iso(Date.now()+10_000),0));
  const cancelled = await alice('lamp/cancel-schedule',{deviceId,expectedRevision:first.version});
  await alice('lamp/schedule',make(iso(Date.now()+10_000),first.version),409);
  const due = Date.now()+700;
  await alice('lamp/schedule',make(iso(due),cancelled.version));
  // Only the device contacts the service during delivery. Nothing in the page drives this timer.
  await delay(Math.max(0,due-Date.now()+300));
  const {command:received} = await link('poll',{sessionId});
  assert.ok(received);
  assert.deepEqual((await link('check',{sessionId,id:received.id})).command,received);
  await link('ack',{sessionId,id:received.id});
  const {schedule,history} = await alice(read);
  assert.deepEqual(history.map(x=>x.status),['applied','cancelled']);
  assert.equal(schedule.commandId,received.id);
  assert.ok(schedule.appliedAt);
  assert.deepEqual((await alice('export')).records.lamp.schedules,history);
  assert.deepEqual((await bob('export')).records.lamp.schedules,[]);
});
