import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { lampAction, lampState } from '../server/lamp-device.mjs';
import { issueLampPairCode, lampDeviceRequest } from '../server/lamp-link.mjs';
import { serverOrigin } from '../scripts/lamp-simulator-client.mjs';
import { openActuator } from '../scripts/lamp-simulator-store.mjs';

const cli = fileURLToPath(new URL('../scripts/lamp-simulator.mjs',import.meta.url));
async function until(fn) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const result = fn();
    if (result) return result;
    await delay(15);
  }
  assert.fail('等待灯进程的状态变更超时');
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'shadow-lamp-'));
  const db = openStore(':memory:');
  ensurePlayer(db,'alice');
  const {id:deviceId} = lampAction(db,'alice','bind',{});
  lampAction(db,'alice','grants',{deviceId,control:true});
  const {pairCode} = issueLampPairCode(db,'test-secret','alice',randomUUID(),{deviceId});
  const processes = new Set();
  const state = { offline:false, blockBefore:null, blockAfter:null, held:null, calls:[], privateValues:[pairCode] };
  const server = createServer(async (req,res) => {
    const action = req.url.split('/').at(-1);
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    state.calls.push({action,cookie:req.headers.cookie,method:req.method,url:req.url});
    if (state.offline) { res.destroy(); return; }
    const respond = () => {
      try {
        const result = lampDeviceRequest(db,action,req.headers.authorization,body);
        if (result.token) state.privateValues.push(result.token);
        if (result.sessionId) state.privateValues.push(result.sessionId);
        const send = () => { res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify(result)); };
        const holdReceipt = state.blockAfter === 'receipt' && ['ack','report'].includes(action);
        if (state.blockAfter === action || holdReceipt) { state.blockAfter=null; state.held=send; } else send();
      } catch (err) {
        state.calls.at(-1).errorCode = err.lampCode;
        res.writeHead(err.status ?? 500,{'content-type':'application/json'});
        res.end(JSON.stringify({code:err.lampCode}));
      }
    };
    if (state.blockBefore === action) { state.blockBefore=null; state.held=respond; } else respond();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  function start(...args) {
    const child = spawn(process.execPath,[cli,...args,'--state',dir],{stdio:['pipe','pipe','pipe']});
    processes.add(child);
    const result = {child,out:'',err:''};
    child.stdout.on('data', chunk => { result.out += chunk; });
    child.stderr.on('data', chunk => { result.err += chunk; });
    result.done = once(child,'close').then(([code]) => { processes.delete(child); return code; });
    return result;
  }
  async function cmd(...args) {
    const proc = start(...args);
    proc.child.stdin.end();
    assert.equal(await proc.done,0,proc.err);
    return JSON.parse(proc.out);
  }
  function run() {
    const proc = start('run','--interval-ms','50');
    proc.child.stdin.end();
    return proc;
  }
  t.after(async () => {
    const remaining = [...processes].map(child => { const end=once(child,'close'); child.kill('SIGKILL'); return end; });
    await Promise.all(remaining);
    server.closeAllConnections();
    await new Promise(finish => server.close(finish));
    db.close();
    rmSync(dir,{force:true,recursive:true});
  });
  const pairing = start('pair','--server','http://127.0.0.1:' + server.address().port);
  pairing.child.stdin.end(pairCode + '\n');
  assert.equal(await pairing.done,0,pairing.err);
  assert.equal(JSON.parse(pairing.out).deviceId,deviceId);
  assert.equal(statSync(join(dir,'lamp.sqlite')).mode & 0o777,0o600);
  function privateOutput(...outputs) {
    for (const value of state.privateValues) assert.ok(outputs.every(output => !output.includes(value)));
    assert.ok(state.calls.every(call => call.method === 'POST' && !call.cookie && /^\/api\/lamp\/v1\/\w+$/.test(call.url)));
  }
  privateOutput(pairing.out,pairing.err);
  return { state,cmd,run,start,privateOutput,
    scene: scene => lampAction(db,'alice','scene',{deviceId,scene}).id,
    revoke: () => lampAction(db,'alice','grants',{deviceId,control:false}),
    expireAt: (id,ms) => db.prepare('UPDATE lamp_commands SET expires_at=? WHERE id=?').run(new Date(ms).toISOString(),id),
    serverState: () => lampState(db,'alice') };
}

for (const phase of ['before','after']) test(`回执${phase === 'before' ? '入库前' : '已入库但响应送达前'}断电，重启仅补报一次`,async t => {
  const f = await fixture(t);
  const first = f.run();
  await until(() => first.out.includes('"connected"'));
  const duplicate = f.run();
  assert.equal(await duplicate.done,1);
  assert.match(duplicate.err,/已有灯进程/);
  if (phase === 'before') f.state.blockBefore='ack';
  else f.state.blockAfter='receipt';
  const id = f.scene('focus');
  await until(() => f.state.held && first.out.includes('"applied"'));
  first.child.kill('SIGKILL');
  await first.done;
  const before = await f.cmd('status');
  assert.equal(before.autoApplyCount,1);
  assert.equal(before.brightness,75);
  assert.equal(before.lastActuation.id,id);
  assert.equal(before.pendingReports,1);
  assert.equal(f.serverState().device.reported?.id ?? null,phase === 'before' ? null : id);
  const second = f.run();
  await until(() => second.out.includes('"reported"'));
  const after = await f.cmd('status');
  assert.equal(after.autoApplyCount,1);
  assert.equal(after.pendingReports,0);
  assert.equal(f.serverState().device.reported.id,id);
  assert.equal(f.serverState().events.filter(e => e.commandId===id && e.kind==='acknowledged').length,1);
  f.privateOutput(first.out,first.err,second.out,second.err,JSON.stringify(after));
});

test('肯定核验已发出、在回程撤权，晚到的本地执行不能作为撤权前的成功回执',async t => {
  const f = await fixture(t);
  const runner = f.run();
  await until(() => runner.out.includes('"connected"'));
  f.state.blockAfter='check';
  const id = f.scene('relax');
  await until(() => f.state.held);
  await delay(50);
  f.revoke();
  const stopAt = f.serverState().events.find(event => event.kind==='grants').at;
  await delay(80);
  const releasedAt = Date.now();
  f.state.held();
  await until(() => runner.out.includes('"unconfirmed"'));
  const local = await f.cmd('status');
  assert.equal(local.autoApplyCount,1);
  assert.equal(local.brightness,35);
  assert.equal(local.unconfirmedReports,1);
  assert.equal(local.pendingReports,0);
  assert.equal(local.lastActuation.receipt,'unconfirmed');
  assert.ok(Date.parse(local.lastActuation.localAppliedAt) >= releasedAt);
  assert.ok(local.lastActuation.appliedAt > stopAt);
  assert.equal(f.serverState().device.reported,null);
  assert.equal(f.serverState().commands.find(command => command.id===id).status,'revoked');
  assert.ok(!f.serverState().events.some(event => event.commandId===id && event.kind==='acknowledged'));
});

test('核验请求回程短、去程长时，灯保留同一上界等待服务端时钟，不重复写灯',async t => {
  const f = await fixture(t);
  const runner = f.run();
  await until(() => runner.out.includes('"connected"'));
  f.state.blockBefore='check';
  const id = f.scene('focus');
  await until(() => f.state.held);
  await delay(250);
  f.state.held();
  await until(() => runner.out.includes('"reported"'));
  const local = await f.cmd('status');
  assert.ok(f.state.calls.some(call => call.errorCode==='report_clock_pending'));
  assert.equal(local.autoApplyCount,1);
  assert.equal(local.pendingReports,0);
  assert.equal(local.unconfirmedReports,0);
  assert.ok(Date.parse(local.lastActuation.appliedAt) - Date.parse(local.lastActuation.localAppliedAt) >= 200);
  assert.equal(f.serverState().device.reported.id,id);
  assert.equal(f.serverState().device.reported.reportedAt,local.lastActuation.appliedAt);
});

test('升级旧灯目录，只有核验时刻的旧待报记录保留次数并标为无法核实',t => {
  const dir = mkdtempSync(join(tmpdir(),'shadow-lamp-upgrade-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const old = new DatabaseSync(join(dir,'lamp.sqlite'));
  old.exec(`CREATE TABLE actuations(kind TEXT,id TEXT,device_id TEXT,brightness INTEGER,kelvin INTEGER,
    applied_at TEXT NOT NULL,receipt TEXT,PRIMARY KEY(kind,id));
    INSERT INTO actuations VALUES('command','old','old-device',50,3900,'2026-11-30T13:00:00.000Z','pending');`);
  old.close();
  const store = openActuator(dir);
  t.after(() => store.close());
  const state = store.status();
  assert.equal(state.autoApplyCount,1);
  assert.equal(state.unconfirmedReports,1);
  assert.equal(state.lastActuation.appliedAt,null);
  assert.equal(state.lastActuation.localAppliedAt,null);
  assert.equal(store.pendingReport(),undefined);
});

test('输出已提交而无法取得提交后的时间上界时，重开日志也不再执行或补报成功',t => {
  const dir = mkdtempSync(join(tmpdir(),'shadow-lamp-uncertain-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const command = {id:randomUUID(),deviceId:randomUUID(),brightness:31,colorTemperatureK:3500};
  const store = openActuator(dir);
  store.pair('http://127.0.0.1',command.deviceId,'test-device');
  const revision = store.state().revision;
  let samples = 0;
  const result = store.apply(command,revision,() => ++samples===1 ? new Date().toISOString() : null);
  assert.deepEqual(result,{fresh:true,appliedAt:null});
  store.close();
  const restored = openActuator(dir);
  t.after(() => restored.close());
  assert.equal(restored.apply(command,revision,() => new Date().toISOString()),null);
  const state = restored.status();
  assert.equal(state.brightness,31);
  assert.equal(state.autoApplyCount,1);
  assert.equal(state.unconfirmedReports,1);
  assert.ok(state.lastActuation.localAppliedAt);
  assert.equal(state.lastActuation.appliedAt,null);
  assert.equal(restored.pendingReport(),undefined);
});

test('核验在有效期内完成，响应抵达灯时已经过期则保持原样',async t => {
  const f = await fixture(t);
  const runner = f.run();
  await until(() => runner.out.includes('"connected"'));
  f.state.blockAfter='check';
  const id = f.scene('night');
  const deadline = Date.now() + 650;
  f.expireAt(id,deadline);
  await until(() => f.state.held);
  const polls = () => f.state.calls.filter(call => call.action==='poll').length;
  const previous = polls();
  await delay(Math.max(0,deadline-Date.now()+5));
  f.state.held();
  await until(() => polls()>previous);
  const status = await f.cmd('status');
  assert.equal(status.autoApplyCount,0);
  assert.equal(status.brightness,0);
  assert.equal(f.serverState().device.reported,null);
});

test('核验响应在途时先转旋钮，恢复须等本地值和解除请求均获确认',async t => {
  const f = await fixture(t);
  const runner = f.run();
  await until(() => runner.out.includes('"connected"'));
  f.state.blockAfter='check';
  const old = f.scene('night');
  await until(() => f.state.held);
  assert.equal((await f.cmd('manual','56','3200')).manualPending,true);
  const requested = await f.cmd('resume');
  assert.equal(requested.manualOverride,true);
  assert.equal(requested.resumePending,true);
  f.state.held();
  await until(() => runner.out.includes('"resumed"'));
  const status = await f.cmd('status');
  assert.equal(status.autoApplyCount,0);
  assert.equal(status.brightness,56);
  assert.equal(status.manualOverride,false);
  assert.equal(f.serverState().device.reported.brightness,56);
  assert.equal(f.serverState().commands.find(c => c.id===old).status,'superseded');
  const next = f.scene('relax');
  await until(() => f.serverState().device.reported.id===next);
  assert.equal((await f.cmd('status')).autoApplyCount,1);
});

test('断网后本地旋钮可用，恢复网络先回报旋钮，丢弃离线场景',async t => {
  const f = await fixture(t);
  const runner = f.run();
  await until(() => runner.out.includes('"connected"'));
  f.state.offline=true;
  await until(() => runner.out.includes('"disconnected"'));
  const id = f.scene('focus');
  const local = await f.cmd('manual','23','3700');
  assert.equal(local.manualOverride,true);
  assert.equal(local.manualPending,true);
  assert.equal(local.brightness,23);
  const count = f.state.calls.length;
  f.state.offline=false;
  await until(() => runner.out.includes('"manual-reported"'));
  const actions = f.state.calls.slice(count).map(x => x.action);
  assert.ok(actions.indexOf('manual') >= 0);
  assert.ok(!actions.slice(0,actions.indexOf('manual')).includes('poll'));
  assert.ok(!actions.includes('check'));
  assert.equal(f.serverState().commands.find(c => c.id===id).status,'superseded');
  assert.equal(f.serverState().device.reported.brightness,23);
  const reconnected = await f.cmd('status');
  assert.equal(reconnected.autoApplyCount,0);
  assert.equal(reconnected.manualPending,false);
  assert.equal(reconnected.manualOverride,true);
});

test('模拟灯凭据只发至配置的 HTTPS 或本机回环源',() => {
  for (const bad of ['http://another-host.test','https://user:pw@lamp.test','https://lamp.test/?token=x','https://lamp.test/path','file:///private']) {
    assert.throws(() => serverOrigin(bad));
  }
  assert.equal(serverOrigin('http://[::1]:4186/'),'http://[::1]:4186');
  assert.equal(serverOrigin('https://lamp.test/'),'https://lamp.test');
});
