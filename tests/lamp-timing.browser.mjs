import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {root} from '../server/paths.mjs';
import {launchBrowser} from './browser.mjs';

function child(args,{env={},input}={}) {
  const proc=spawn(process.execPath,args,{cwd:root,env:{...process.env,...env},stdio:['pipe','pipe','pipe']});
  let out='',err='';
  proc.stdout.on('data',chunk=>{out+=chunk;});
  proc.stderr.on('data',chunk=>{err+=chunk;});
  const closed=new Promise((ok,reject)=>{proc.once('error',reject);proc.once('close',(code,signal)=>ok({code,signal,out,err}));});
  proc.stdin.on('error',()=>{});
  proc.stdin.end(input);
  return {proc,closed};
}
async function stop(p,signal='SIGTERM') {
  if(!p) return;
  if(p.proc.exitCode===null && p.proc.signalCode===null) p.proc.kill(signal);
  await p.closed;
}
async function until(read,limit=8000,label='等待结果') {
  const end=Date.now()+limit;
  do {const value=await read();if(value) return value;await delay(100);} while(Date.now()<end);
  throw Error(label+'超时');
}
function localStamp(ms,zone) {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(ms).replace(' ','T');
}
const listen=s=>new Promise(ok=>s.listen(0,'127.0.0.1',()=>ok(s.address().port)));
function closeServer(s){s.closeAllConnections();return new Promise(ok=>s.close(ok));}
const future=ms=>new Date(Math.ceil((Date.now()+ms)/1000)*1000).toISOString();
const afterTime=async iso=>{await delay(Math.max(0,Date.parse(iso)-Date.now()+250));};

// Only the device's TCP path crosses this proxy. A real Shadow server and a
// separate simulator process keep running when the test closes the browser.
function deviceNetwork(origin) {
  const net={offline:false,dropAck:false,checkGate:null,connects:0,deniedRequests:0};
  net.server=createServer(async(req,res)=>{
    try {
      if(net.offline){net.deniedRequests++;return res.destroy();}
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const path=req.url;
      if(path.endsWith('/check') && net.checkGate) {
        const gate=net.checkGate; net.checkGate=null;
        gate.seen(JSON.parse(Buffer.concat(chunks)).id);
        await gate.released;
      }
      if(path.endsWith('/ack') && net.dropAck) {
        net.offline=true;net.dropAck=false;
        return res.destroy();
      }
      const headers={'content-type':'application/json'};
      if(req.headers.authorization) headers.authorization=req.headers.authorization;
      const response=await fetch(origin+path,{method:'POST',headers,body:Buffer.concat(chunks)});
      if(path.endsWith('/connect') && response.ok) net.connects++;
      res.writeHead(response.status,{'Content-Type':'application/json'});
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {res.destroy();}
  });
  net.holdNextCheck=()=>{
    const seen=Promise.withResolvers(), release=Promise.withResolvers();
    net.checkGate={seen:seen.resolve,released:release.promise};
    return {seen:seen.promise,release:release.resolve};
  };
  return net;
}

test('关闭浏览器后独立台灯按时执行；改期、取消、旋钮、断网和丢回执均不重放旧命令',{timeout:190_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-timed-lamp-'));
  const deviceDir=join(dir,'actuator'),serverDir=join(dir,'server');
  const portProbe=createServer();const port=await listen(portProbe);await closeServer(portProbe);
  const origin='http://127.0.0.1:'+port;
  const net=deviceNetwork(origin);
  const remote='http://127.0.0.1:'+await listen(net.server);
  let server,device,browser,api;
  t.after(async()=>{
    await browser?.close();await api?.dispose();await stop(device);await closeServer(net.server);await stop(server);
    await rm(dir,{recursive:true,force:true});
  });
  async function startServer(){
    server=child(['server/start.mjs'],{env:{HOST:'127.0.0.1',PORT:String(port),PLAYER_DATA_DIR:serverDir,PLAYER_DEMO:'0',PLAYER_HTTPS:'0',PLAYER_OPS_SCAN_ENABLED:'0'}});
    await until(()=>fetch(origin+'/api/community/session').then(r=>r.ok).catch(()=>false),10000,'启动 Shadow');
  }
  async function cli(args,input) {
    const r=await child(['scripts/lamp-simulator.mjs',...args,'--state',deviceDir],{input}).closed;
    assert.equal(r.code,0,'模拟灯命令失败 '+args[0]+': '+r.err);
    return JSON.parse(r.out.trim());
  }
  const status=()=>cli(['status']);
  const startDevice=()=>{device=child(['scripts/lamp-simulator.mjs','run','--interval-ms','200','--state',deviceDir]);};
  await startServer();
  browser=await launchBrowser();
  const ctx=await browser.newContext({timezoneId:'UTC',viewport:{width:390,height:844}});
  const headers={Origin:origin,'X-Community-Request':'1','X-Player-Request':'1','X-Player-Timezone':'UTC'};
  const registration=await ctx.request.post(origin+'/api/community/register',{headers,data:{
    name:'独立台灯验收',email:randomUUID()+'@example.test',password:randomUUID(),
  }});
  assert.ok(registration.ok());
  const storage=await ctx.storageState();
  // This account client only checks Shadow and acts as the owner; it is never passed to the lamp.
  const {request}=await import('playwright-core');
  api=await request.newContext({baseURL:origin,storageState:storage,extraHTTPHeaders:headers});
  async function player(path,body) {
    const url='/api/player/v1/'+path;
    const r=body===undefined ? await api.get(url) : await api.post(url,{headers:{'Idempotency-Key':randomUUID()},data:body});
    assert.ok(r.ok(),path+' '+r.status()+' '+(r.ok()?'':await r.text()));
    return r.json();
  }
  const state=await player('rhythm/state'), zone=state.timezone;
  // Construct an actual upcoming minute boundary as the default plan, without a test-only server clock.
  const dueMs=Math.ceil((Date.now()+18_000)/60000)*60_000;
  const wanted=new Date(dueMs).toISOString();
  const wake=localStamp(dueMs+150*60_000,zone).slice(11,16);
  await player('rhythm/settings',{...state.settings,enabled:true,wakeTime:wake,sleepMinutes:120});
  let plan=(await player('rhythm/state')).plan;
  if(plan.windDownAt!==wanted) plan=(await player('rhythm/state?wake=tomorrow')).plan;
  assert.equal(plan.windDownAt,wanted);
  const {id:deviceId}=await player('lamp/bind',{});
  await player('lamp/grants',{deviceId,control:true});
  let page=await ctx.newPage();
  const button=(label)=>page.getByRole('button',{name:label,exact:true});
  await page.goto(origin+'/player/#lamp');
  await button('生成配对码').click();
  const code=await page.getByLabel('一次性配对码',{exact:true}).textContent();
  await cli(['pair','--server',remote],code+'\n');
  startDevice();
  await page.getByText('独立台灯在线',{exact:true}).waitFor();
  const timeInput=()=>page.getByLabel('本次亮灯时间');
  if((await timeInput().inputValue()).slice(0,16)!==localStamp(dueMs,zone).slice(0,16))
    await button('查看下一晚').click();
  await button('确认定时调光').click();
  const history=()=>player('lamp/schedule?deviceId='+deviceId);
  const expectRow=(dueAt,predicate,timeout=8000)=>until(async()=>{
    const row=(await history()).history.find(r=>r.dueAt===dueAt);
    return row && predicate(row) && row;
  },timeout,'核对定时 '+dueAt);
  await expectRow(wanted,r=>r.status==='armed');
  await browser.close();browser=null;
  assert.ok(Date.now()<dueMs,'必须先关闭浏览器');
  await stop(server);await startServer();
  const first=await expectRow(wanted,r=>r.status==='applied' && r.appliedAt,dueMs-Date.now()+7000);
  const one=await status();
  assert.equal(one.autoApplyCount,1);assert.equal(one.brightness,35);assert.equal(one.colorTemperatureK,3000);
  assert.equal(one.lastActuation.id,first.commandId);
  const deviation=Date.parse(one.lastActuation.localAppliedAt)-dueMs;
  assert.ok(deviation>=0 && deviation<2000,'实际灯端执行必须在本次窗口内');
  t.diagnostic(JSON.stringify({case:'关页并重启服务',dueAt:wanted,queuedAt:first.queuedAt,deviceLocalAppliedAt:one.lastActuation.localAppliedAt,
    appliedAtUpperBound:first.appliedAt,receivedAt:first.receivedAt,delayMs:deviation,commandId:first.commandId,actualWrites:one.autoApplyCount}));

  browser=await launchBrowser();
  const second=await browser.newContext({timezoneId:'UTC',storageState:storage});
  page=await second.newPage();
  await page.goto(origin+'/player/#lamp');
  await page.getByText('独立台灯在线',{exact:true}).waitFor();
  async function setTime(at,name) {
    await button(name).waitFor();
    await timeInput().fill(localStamp(Date.parse(at),zone));
    await button(name).click();await expectRow(at,r=>r.status==='armed');
  }
  async function arm(at) {
    const latest=(await history()).schedule;
    return player('lamp/schedule',{deviceId,expectedRevision:latest?.revision??0,dueAt:at,
      wakeDate:plan.date,windDownAt:plan.windDownAt,timezone:zone});
  }
  const old=future(3500),replacement=future(7500);
  await setTime(old,'确认定时调光');await setTime(replacement,'确认改期');
  await afterTime(old);assert.equal((await status()).autoApplyCount,1);
  const changed=await expectRow(replacement,r=>r.status==='applied');
  assert.equal((await status()).autoApplyCount,2);assert.equal((await expectRow(old,r=>r.status==='rescheduled')).commandId,null);
  t.diagnostic(JSON.stringify({case:'改期',old,replacement,actualWrites:2,commandId:changed.commandId}));

  const cancelled=future(3500);
  await setTime(cancelled,'确认定时调光');
  await button('取消本次调光').click();await expectRow(cancelled,r=>r.status==='cancelled');
  await afterTime(cancelled);assert.equal((await status()).autoApplyCount,2);

  // Hold a delivered command just before the lamp's final validation. Cancelling it must still work.
  const lateCancel=future(1800),gate=net.holdNextCheck();
  await arm(lateCancel);
  let staleId;
  try {
    staleId=await Promise.race([gate.seen,delay(7000).then(()=>{throw Error('未观测到执行前核对');})]);
    const live=(await history()).schedule;
    assert.equal(live.status,'queued');
    await player('lamp/cancel-schedule',{deviceId,expectedRevision:live.revision});
  } finally {gate.release();}
  await delay(600);assert.equal((await status()).autoApplyCount,2);
  const stopped=await expectRow(lateCancel,r=>r.status==='cancelled');
  assert.equal(stopped.appliedAt,null);assert.equal(stopped.commandId,staleId);
  t.diagnostic(JSON.stringify({case:'取消',beforeDue:cancelled,afterDelivery:staleId,actualWrites:2}));

  const blocked=future(3300);await arm(blocked);
  net.offline=true;
  const turned=await cli(['manual','22','3100']);
  assert.equal(turned.brightness,22);assert.equal(turned.manualOverride,true);
  await until(()=>net.deniedRequests>0);
  net.offline=false;
  await expectRow(blocked,r=>r.status==='manual');
  await afterTime(blocked);assert.equal((await status()).autoApplyCount,2);
  await cli(['resume']);
  await until(async()=>!(await status()).manualOverride);
  assert.equal((await status()).brightness,22);
  t.diagnostic(JSON.stringify({case:'断网手动接管',locallyApplied:turned.lastActuation.appliedAt,brightness:22,autoWrites:2,manualWrites:turned.manualApplyCount}));

  const offlineTime=future(12000);await arm(offlineTime);
  const previousConnects=net.connects;
  net.offline=true;await afterTime(offlineTime);
  const missed=await expectRow(offlineTime,r=>r.status==='missed');assert.equal(missed.reason,'offline');
  net.offline=false;await until(()=>net.connects>previousConnects);
  await delay(650);assert.equal((await status()).autoApplyCount,2);
  t.diagnostic(JSON.stringify({case:'离线跨过约定时间再重连',dueAt:offlineTime,reason:missed.reason,actualWrites:2}));

  const lost=future(1900);net.dropAck=true;await arm(lost);
  await until(()=>net.offline,8000,'丢弃设备回执');
  await stop(device,'SIGKILL');device=null;
  const before=await status();
  assert.equal(before.autoApplyCount,3);assert.equal(before.pendingReports,1);
  net.offline=false;startDevice();
  const recovered=await expectRow(lost,r=>r.appliedAt);
  await until(async()=>(await status()).pendingReports===0);
  const final=await status();
  assert.equal(final.autoApplyCount,3);assert.equal(final.manualApplyCount,1);
  assert.equal(recovered.commandId,before.lastActuation.id);assert.equal(final.lastActuation.id,before.lastActuation.id);
  t.diagnostic(JSON.stringify({case:'灯已执行，回执丢失后杀进程再启动',commandId:recovered.commandId,appliedAt:recovered.appliedAt,
    writesBeforeRestart:before.autoApplyCount,writesAfterRestart:final.autoApplyCount,pendingReports:final.pendingReports}));
});
