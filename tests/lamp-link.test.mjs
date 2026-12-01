import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { lampAction, lampState } from '../server/lamp-device.mjs';
import { issueLampPairCode, lampDeviceRequest, lampOnline, resetLampConnections } from '../server/lamp-link.mjs';

const status = expected => error => error.status === expected;
const code = expected => error => error.lampCode === expected;
const stamp = ms => new Date(ms).toISOString();
function rig(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db,'owner');
  const clock = { now: Date.parse('2026-11-30T08:30:00.000Z') };
  const player = (action,body) => command(db,'owner',randomUUID(),{route:'lamp/'+action,body},
    () => lampAction(db,'owner',action,body,clock.now));
  const {id:deviceId} = player('bind',{});
  const action = (name,body={}) => player(name,{deviceId,...body});
  const pairCode = (requestKey=randomUUID()) =>
    issueLampPairCode(db,Buffer.alloc(32,1),'owner',requestKey,{deviceId},clock.now);
  const device = (name,token,body) => lampDeviceRequest(db,name,token && 'Bearer '+token,body,clock.now);
  const token = device('pair',null,{pairCode:pairCode().pairCode}).token;
  const connect = () => device('connect',token,{}).sessionId;
  let sessionId = connect();
  const request = (name,body={}) => device(name,token,{sessionId,...body});
  const reconnect = () => { sessionId = connect(); return sessionId; };
  action('grants',{control:true});
  return {db,clock,deviceId,token,device,request,connect,reconnect,pairCode,action,
    state:()=>lampState(db,'owner',clock.now), session:()=>sessionId,
    scene:()=>action('scene',{scene:'relax'}).id, tick:ms=>{clock.now+=ms;}};
}

test('独立凭证只领取本灯五字段，撤权和旋钮在最后一次核验前生效',t=>{
  const r = rig(t);
  const id = r.scene();
  assert.equal(r.request('check',{id}).command,null);
  assert.throws(()=>r.request('ack',{id}),code('invalid_command'));
  const {command:offered,serverTime} = r.request('poll');
  assert.deepEqual(offered,{id,deviceId:r.deviceId,brightness:35,colorTemperatureK:3000,expiresAt:stamp(r.clock.now+60_000)});
  assert.equal(serverTime,stamp(r.clock.now));
  assert.throws(()=>r.request('ack',{id}),code('invalid_command'));
  assert.deepEqual(r.request('check',{id}).command,offered);
  assert.equal(r.request('check',{id:randomUUID()}).command,null);
  r.action('grants',{control:false});
  assert.equal(r.request('check',{id}).command,null);
  assert.equal(r.request('poll').command,null);
  assert.throws(()=>r.request('ack',{id}),code('invalid_command'));
  const local = {operationId:randomUUID(),brightness:9,colorTemperatureK:2900};
  const knob = r.request('manual',local);
  assert.deepEqual(r.request('manual',local),knob);
  assert.throws(()=>r.request('manual',{...local,brightness:10}),code('operation_conflict'));
  assert.equal(r.state().device.reported.id,knob.id);
  assert.equal(r.state().device.reported.source,'device');
  assert.equal(r.state().device.manualOverride,true);
  r.action('grants',{control:true});
  assert.throws(()=>r.scene(),status(409));
  const next = {...local,operationId:randomUUID(),brightness:17};
  const second = r.request('manual',next);
  assert.deepEqual(r.request('manual',local),knob);
  assert.equal(r.state().device.reported.id,second.id);
  assert.throws(()=>r.request('resume',{operationId:local.operationId}),code('stale_override'));
  r.request('resume',{operationId:next.operationId});
  r.request('resume',{operationId:next.operationId});
  assert.equal(r.state().device.manualOverride,false);
  assert.equal(r.state().events.filter(x=>x.kind==='resumed').length,1);
  const fresh = r.scene();
  r.request('poll'); r.request('check',{id:fresh});
  assert.deepEqual(r.request('ack',{id:fresh}),{ok:true,id:fresh});
  assert.deepEqual(r.request('ack',{id:fresh}),{ok:true,id:fresh});
  assert.equal(r.state().events.filter(x=>x.kind==='acknowledged' && x.commandId===fresh).length,1);
  assert.equal(r.request('poll').command,null);
});

test('重连后核销执行日志只记原时间；过期、未核验和断线后的自报均拦截',t=>{
  const r = rig(t);
  const id = r.scene();
  r.request('poll'); r.request('check',{id});
  r.tick(1);
  const appliedAt = stamp(r.clock.now);
  r.tick(1);
  const oldSession = r.session();
  resetLampConnections(r.db,r.clock.now);
  assert.equal(r.state().device.link.online,false);
  assert.throws(()=>r.device('poll',r.token,{sessionId:oldSession}),code('stale_session'));
  r.reconnect();
  assert.equal(r.request('poll').command,null);
  assert.equal(r.request('check',{id}).command,null);
  assert.throws(()=>r.request('ack',{id}),code('invalid_command'));
  const local = {operationId:randomUUID(),brightness:13,colorTemperatureK:2800};
  const knob = r.request('manual',local);
  assert.throws(()=>r.request('report',{id,appliedAt:stamp(r.clock.now)}),code('invalid_report'));
  assert.throws(()=>r.request('report',{id,appliedAt:stamp(r.clock.now-3)}),code('invalid_report'));
  assert.deepEqual(r.request('report',{id,appliedAt}),{ok:true,id});
  assert.deepEqual(r.request('report',{id,appliedAt}),{ok:true,id});
  const logged = r.state();
  assert.equal(logged.commands.find(x=>x.id===id).acknowledgedAt,appliedAt);
  assert.equal(logged.commands.find(x=>x.id===id).receivedAt,stamp(r.clock.now));
  assert.equal(logged.device.reported.id,knob.id);
  assert.equal(logged.events.filter(x=>x.kind==='acknowledged' && x.commandId===id).length,1);
  r.request('resume',{operationId:local.operationId});
  const unverified = r.scene();
  r.request('poll'); r.tick(1); r.reconnect();
  assert.throws(()=>r.request('report',{id:unverified,appliedAt}),code('invalid_report'));
  const stale = r.scene();
  r.request('poll'); r.request('check',{id:stale});
  const staleAt = r.clock.now+10_000;
  r.tick(10_000);
  assert.throws(()=>r.request('poll'),code('stale_session'));
  r.tick(1); r.reconnect();
  assert.throws(()=>r.request('report',{id:stale,appliedAt:stamp(staleAt)}),code('invalid_report'));
  const expired = r.scene();
  const offered = r.request('poll').command;
  r.request('check',{id:expired});
  for (let i=0;i<7;i++) { r.tick(9000); r.request('poll'); }
  assert.equal(r.request('check',{id:expired}).command,null);
  assert.throws(()=>r.request('report',{id:expired,appliedAt:offered.expiresAt}),code('invalid_report'));
});

test('生成新码保留当前凭证；轮换、过期和解绑使旧身份失效',t=>{
  const r = rig(t);
  const key = randomUUID();
  const old = r.pairCode(key);
  assert.deepEqual(r.pairCode(key),old);
  const fresh = r.pairCode();
  assert.throws(()=>r.pairCode(key),status(409));
  assert.throws(()=>r.device('pair',null,{pairCode:old.pairCode}),code('invalid_pair_code'));
  const {sessionId} = r.device('connect',r.token,{});
  assert.ok(sessionId);
  const next = r.device('pair',null,{pairCode:fresh.pairCode});
  assert.equal(next.deviceId,r.deviceId);
  assert.notEqual(next.token,r.token);
  assert.throws(()=>r.device('pair',null,{pairCode:fresh.pairCode}),code('invalid_pair_code'));
  assert.throws(()=>r.device('connect',r.token,{}),code('invalid_credential'));
  const link = r.state().device.link;
  assert.deepEqual(link,{paired:true,online:false,lastSeenAt:null});
  const expired = r.pairCode();
  r.tick(300000);
  assert.throws(()=>r.device('pair',null,{pairCode:expired.pairCode}),code('invalid_pair_code'));
  r.device('connect',next.token,{});
  assert.equal(lampOnline(r.db,'owner',r.deviceId,r.clock.now,r.clock.now-1),false);
  const waiting = r.pairCode();
  r.action('unbind');
  assert.throws(()=>r.device('connect',next.token,{}),code('invalid_credential'));
  assert.throws(()=>r.device('pair',null,{pairCode:waiting.pairCode}),code('invalid_pair_code'));
  assert.deepEqual(r.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('真实 HTTP 配对隔离玩家与设备身份、不导出凭证和回执私密字段', async t=>{
  const dir = mkdtempSync(join(tmpdir(),'shadow-device-pair-'));
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir}});
  const server = createServer((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    suite.close(); rmSync(dir,{recursive:true,force:true});
  });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const headers = {'Content-Type':'application/json'};
  async function call(path,body,extra={},expected=200) {
    const response = await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{...headers,...extra},
      ...(body!==undefined && {body:JSON.stringify(body)})});
    const data=await response.json();
    assert.equal(response.status,expected,data.error);
    assert.equal(response.headers.get('cache-control'),'no-store');
    return { data, cookie:response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function player(name) {
    const account = await call('/api/community/register',{name,email:name+'@test.invalid',password:'independent-lamp-fixture'},
      {Origin:origin,'X-Community-Request':'1'});
    return async (route,body,expected=200,extra={})=>(await call('/api/player/v1/'+route,body,
      {Origin:origin,Cookie:account.cookie,'X-Player-Request':'1','Idempotency-Key':randomUUID(),...extra},expected)).data;
  }
  const a = await player('Alice'), b = await player('Bobby');
  const device = async (route,token,body,expected=200,extra={})=>(await call('/api/lamp/v1/'+route,body,
    {...(token && {Authorization:'Bearer '+token}),...extra},expected)).data;
  const linkId=(await a('lamp/bind',{})).id;
  const otherId=(await b('lamp/bind',{})).id;
  await b('lamp/pair-code',{deviceId:linkId},404);
  await a('lamp/pair-code',{deviceId:linkId},403,{Origin:'https://wrong.test'});
  await a('lamp/pair-code',{deviceId:linkId,notes:'private'},400);
  const pairKey=randomUUID();
  const pairing=await a('lamp/pair-code',{deviceId:linkId},200,{'Idempotency-Key':pairKey});
  const [first,second]=await Promise.all([0,1].map(async()=>{
    const response=await fetch(origin+'/api/lamp/v1/pair',{method:'POST',headers,body:JSON.stringify({pairCode:pairing.pairCode})});
    return {status:response.status,data:await response.json()};
  }));
  assert.deepEqual([first.status,second.status].sort(),[200,401]);
  const {token}=first.status===200?first.data:second.data;
  await a('lamp/pair-code',{deviceId:linkId},409,{'Idempotency-Key':pairKey});
  const {sessionId}=await device('connect',token,{});
  await device('connect',null,{},401);
  await call('/api/player/v1/state',undefined,{Authorization:'Bearer '+token},401);
  await device('poll',token,{sessionId,deviceId:otherId},400);
  const other = await b('lamp/pair-code',{deviceId:otherId});
  const otherToken = (await device('pair',null,{pairCode:other.pairCode})).token;
  const otherSession = (await device('connect',otherToken,{})).sessionId;
  await device('poll',otherToken,{sessionId},409);
  await a('lamp/grants',{deviceId:linkId,control:true});
  const {id}=await a('lamp/scene',{deviceId:linkId,scene:'focus'});
  await a('lamp/output?deviceId='+linkId,undefined,403);
  await a('lamp/ack',{deviceId:linkId,id,source:'simulator'},403);
  await a('lamp/deliver',{deviceId:linkId,id,source:'simulator'},403);
  await a('lamp/resume',{deviceId:linkId},403);
  await a('lamp/manual',{deviceId:linkId,brightness:7,colorTemperatureK:2800},403);
  assert.equal((await device('check',otherToken,{sessionId:otherSession,id})).command,null);
  await device('ack',otherToken,{sessionId:otherSession,id},409);
  const offer=await device('poll',token,{sessionId});
  assert.deepEqual(Object.keys(offer).sort(),['command','serverTime']);
  assert.deepEqual(Object.keys(offer.command).sort(),['brightness','colorTemperatureK','deviceId','expiresAt','id']);
  await device('check',token,{sessionId,id}); await device('ack',token,{sessionId,id});
  assert.equal((await a('lamp/state')).device.reported.source,'device');
  const archive = JSON.stringify(await a('export'));
  const receipts = JSON.stringify(suite.db.prepare('SELECT * FROM command_receipts').all());
  const stored = JSON.stringify(suite.db.prepare('SELECT * FROM lamp_links').all());
  for(const secret of [pairing.pairCode,other.pairCode,token,otherToken,sessionId,otherSession]){
    assert.ok(!archive.includes(secret)); assert.ok(!receipts.includes(secret)); assert.ok(!stored.includes(secret));
  }
  assert.equal((await b('export')).records.lamp.commands.length,0);
  await a('lamp/unbind',{deviceId:linkId}); await device('connect',token,{},401);
  await device('poll',otherToken,{sessionId:otherSession});
});

test('旋钮或撤权之后只接受停止前已执行的设备日志，正常回执保留设备执行时间', t=>{
  const r = rig(t);
  const id = r.scene();
  r.request('poll'); r.request('check',{id});
  r.tick(2);
  const appliedAt = stamp(r.clock.now);
  r.tick(4);
  const local = {operationId:randomUUID(),brightness:22,colorTemperatureK:3200};
  const knob = r.request('manual',local);
  assert.throws(()=>r.request('report',{id,appliedAt:stamp(r.clock.now)}),code('invalid_report'));
  assert.equal(r.request('report',{id,appliedAt}).id,id);
  assert.equal(r.state().device.reported.id,knob.id);
  r.request('resume',{operationId:local.operationId});
  const second = r.scene();
  r.request('poll'); r.request('check',{id:second}); r.tick(2);
  const at = stamp(r.clock.now);
  r.tick(12);
  r.request('ack',{id:second,appliedAt:at});
  assert.throws(()=>r.request('report',{id:second,appliedAt:stamp(r.clock.now)}),code('invalid_report'));
  assert.equal(r.state().device.reported.reportedAt,at);
  assert.equal(r.state().device.reported.receivedAt,stamp(r.clock.now));
  const third = r.scene();
  r.request('poll'); r.request('check',{id:third}); r.tick(1);
  r.action('grants',{control:false});
  assert.throws(()=>r.request('ack',{id:third,appliedAt:stamp(r.clock.now)}),code('invalid_report'));
});

test('在途核验把执行上界带过撤权边界时保持未确认，短暂未来上界只允许等待重试', t=>{
  const r = rig(t);
  const id = r.scene();
  r.request('poll'); r.request('check',{id});
  const checkedAt = stamp(r.clock.now);
  const appliedAt = stamp(r.clock.now+50);
  assert.equal(r.state().commands[0].checkedAt,checkedAt);
  assert.equal(r.state().commands[0].receivedAt,null);
  assert.throws(()=>r.request('ack',{id,appliedAt}),code('report_clock_pending'));
  assert.throws(()=>r.request('report',{id,appliedAt:stamp(r.clock.now+2501)}),code('invalid_report'));
  r.tick(10);
  r.action('grants',{control:false});
  const stoppedAt = stamp(r.clock.now);
  assert.equal(r.state().commands[0].stoppedAt,stoppedAt);
  assert.equal(r.state().commands[0].authorizationEndsAt,stoppedAt);
  assert.throws(()=>r.request('report',{id,appliedAt}),code('invalid_report'));
  r.tick(100);
  assert.throws(()=>r.request('report',{id,appliedAt}),code('invalid_report'));
  assert.equal(r.state().device.reported,null);
  r.action('grants',{control:true});
  const fresh=r.scene();
  r.request('poll'); r.request('check',{id:fresh});
  const bound=stamp(r.clock.now+20);
  assert.throws(()=>r.request('ack',{id:fresh,appliedAt:bound}),code('report_clock_pending'));
  r.tick(20);
  assert.equal(r.request('report',{id:fresh,appliedAt:bound}).id,fresh);
  assert.equal(r.state().device.reported.reportedAt,bound);
});
