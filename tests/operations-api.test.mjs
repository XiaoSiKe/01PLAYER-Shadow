import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSuite} from '../server/api.mjs';
import {createOpsTelemetry} from '../server/ops-telemetry.mjs';

test('更新历史已过期时 Prometheus 不再沿用旧成功读数',async()=>{
  const telemetry=createOpsTelemetry();
  assert.match(await telemetry.metrics({finishedAt:new Date().toISOString(),errors:0,status:'completed'}),/player_ops_last_scan_success 1/);
  assert.doesNotMatch(await telemetry.metrics(null),/player_ops_last_scan_/);
});

async function listen(handler) {
  const server=http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {origin:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}

test('运营 API 按当前管理员授权，采样与公开抓取分离，管理员可读取真实运行指标、外部告警与持久的操作记录', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'01p-ops-api-'));
  const token=randomUUID();
  const alerts=await listen((req,res)=>{
    assert.equal(req.url,'/api/v1/alerts');
    assert.equal(req.headers.authorization,'Bearer read-alerts-fixture');
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({status:'success',data:{alerts:[
      {state:'firing',labels:{suite:'01player',instance:'a',alertname:'ShadowDown',severity:'critical'},annotations:{summary:'目标掉线'},activeAt:new Date().toISOString()},
      {state:'firing',labels:{suite:'01player',instance:'b',alertname:'OtherShadow'},annotations:{}},
      {state:'firing',labels:{suite:'another',alertname:'private-alert'},annotations:{}},
    ]}}));
  });
  const env={PLAYER_DATA_DIR:join(dir,'instance'),PLAYER_OPS_SCAN_ENABLED:'0',PLAYER_OPS_METRICS_TOKEN:token,PLAYER_UPSTREAM_RECEIPTS_DIR:dir,
    PLAYER_OPS_PROMETHEUS_URL:alerts.origin,PLAYER_OPS_PROMETHEUS_INSTANCE:'a',PLAYER_OPS_PROMETHEUS_READ_TOKEN:'read-alerts-fixture',
    COMMUNITY_ADMIN_EMAIL:'ops-admin@example.test',COMMUNITY_ADMIN_PASSWORD:'temporary-ops-test-password'};
  const suite=createSuite({env,opsOptions:{seedReportPath:false,runScan:async()=>({code:0,report:{
    checkedAt:new Date().toISOString(),rows:[{id:'package',name:'package',type:'npm',status:'一致'}],dsh:{},changes:[]}})}});
  const app=await listen((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
  t.after(async()=>{await app.close();await suite.close();await alerts.close();rmSync(dir,{recursive:true,force:true});});
  function client() {
    let cookie='';
    return async (path,body,extra={})=>{
      const resp=await fetch(app.origin+'/api/'+path,{method:body===undefined?'GET':'POST',
        headers:{origin:app.origin,cookie,'Content-Type':'application/json','X-Player-Request':'1','X-Community-Request':'1',
          'Idempotency-Key':randomUUID(),...extra},body:body===undefined?undefined:JSON.stringify(body)});
      if (resp.headers.has('set-cookie')) cookie=resp.headers.get('set-cookie').split(';')[0];
      if (resp.headers.get('content-type')?.includes('json')) return {code:resp.status,data:await resp.json(),cache:resp.headers.get('cache-control')};
      return {code:resp.status,text:await resp.text()};
    };
  }
  const anon=client(), player=client(), admin=client(), ops='player/v1/ops/';
  assert.equal((await anon(ops+'overview')).code,401);
  assert.equal((await player('community/register',{name:'普通玩家',email:'member@example.test',password:'ordinary-example-password'})).code,200);
  for (const path of ['overview','logs','scans','samples','sources','alerts']) assert.equal((await player(ops+path)).code,403);
  assert.equal((await player(ops+'config',{scanEnabled:true,scanIntervalHours:6})).code,403);
  assert.equal((await admin('community/login',{email:env.COMMUNITY_ADMIN_EMAIL,password:env.COMMUNITY_ADMIN_PASSWORD})).code,200);
  assert.equal((await admin(ops+'metrics')).code,401);
  assert.equal((await admin(ops+'sample',{}, {Origin:'https://example.invalid'})).code,403);
  assert.equal((await admin(ops+'overview',undefined,{'X-Player-Identity':'other'})).code,401);
  const patch='a synthetic candidate diff\n', file='1.0.0-'+createHash('sha256').update(patch).digest('hex').slice(0,16)+'.patch';
  writeFileSync(join(dir,file),patch);
  const download=ops+'patch?file='+file;
  assert.equal((await player(download)).code,403);
  assert.equal((await admin(download)).text,patch);
  writeFileSync(join(dir,file),'changed');
  assert.equal((await admin(download)).code,409);
  assert.equal((await admin(ops+'patch?file=..%2Fkeys.bin')).code,400);
  const sample=await admin(ops+'sample',{});
  assert.equal(sample.code,200); assert.equal(sample.data.health.database.ok,true);
  const {data:overview,cache}=await admin(ops+'overview');
  assert.equal(cache,'no-store'); assert.equal(overview.business.openTasks,0);
  assert.equal(overview.external.enabled,true); assert.ok(overview.sample.health.host.memoryTotalBytes>0);
  assert.doesNotMatch(JSON.stringify(overview),/read-alerts-fixture/);
  const external=await admin(ops+'alerts'); assert.deepEqual(external.data.items.map(x=>x.name),['ShadowDown']);
  assert.equal((await admin(ops+'config',{scanIntervalHours:8,scanEnabled:false})).code,200);
  assert.equal((await admin(ops+'scan',{})).code,202);
  for(let i=0;i<100 && !(await admin(ops+'sources?q=package')).data.total;i++) await new Promise(r=>setTimeout(r,10));
  const sources=await admin(ops+'sources?q=package');assert.equal(sources.data.total,1);
  assert.ok((await admin(ops+'logs?category=updates')).data.items.length);
  const scrape=await anon(ops+'metrics',undefined,{Authorization:'Bearer '+token});
  assert.equal(scrape.code,200);assert.match(scrape.text,/player_sqlite_probe_success 1/);assert.match(scrape.text,/player_http_requests_total\{/);
  assert.doesNotMatch(scrape.text,/member@example|temporary-ops-test-password/);
  await admin('community/logout',{});
  assert.equal((await admin(ops+'logs')).code,401);
});
