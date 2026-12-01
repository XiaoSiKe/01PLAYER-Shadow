import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { createOpsMonitor } from '../server/ops-monitor.mjs';
import { openOpsStore } from '../server/ops-store.mjs';
import { runUpstreamScan } from '../server/ops-scanner.mjs';
import { candidateReceipts, dshDifference } from '../scripts/upstreams.mjs';

const health={database:{ok:true,migrationsCurrent:true,quickCheck:{status:'ok'}},backup:{status:'available'}};
const clock=Date.parse('2026-11-30T12:00:00Z');
async function temp(t) {
  const dir=await mkdtemp(join(tmpdir(),'shadow-ops-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
function report(runId,count=1,blocked=false) {
  const rows=[{id:'DeepSeek Harness',name:'DeepSeek Harness',type:'dsh',status:'待评估',latest:'2.0.0',uses:[{module:'Shadow',local:'1.0.0',direct:true}]}];
  for (let i=1;i<count;i++) rows.push({id:'npm:fixture-'+i,name:'fixture-'+i,type:'npm',status:'一致',latest:'1.0.0',uses:[]});
  return {schemaVersion:1,runId,checkedAt:new Date(clock).toISOString(),rows,changes:[{id:'DeepSeek Harness',reason:'上游变化'}],
    dsh:{target:'2.0.0',...(blocked && {attempt:{status:'failed',target:'2.0.0'}})}};
}
async function settled(monitor) {
  const deadline=Date.now()+5000;
  while ((!monitor.overview().latestScan || monitor.overview().activeScan) && Date.now()<deadline) await wait(12);
  assert.equal(monitor.overview().activeScan,null);
  return monitor.overview().latestScan;
}
test('扫描立即受理、并发合并，881 个来源和失败候选可跨重启检索',async t=>{
  const directory=await temp(t);
  let complete, count=0;
  const options={directory,sampleHealth:async()=>health,seedReportPath:false,now:()=>clock,
    runScan:async ({runKey})=>{ count++; await new Promise(resolve=>{complete=resolve;}); return {report:report(runKey,881,true),code:3}; }};
  let m=createOpsMonitor(options);
  try {
    assert.throws(()=>createOpsMonitor(options),{code:'PLAYER_STORE_BUSY'});
    const accepted=m.triggerScan(), repeated=m.triggerScan();
    assert.equal(accepted.run.status,'running'); assert.equal(accepted.coalesced,false);
    assert.equal(repeated.coalesced,true); assert.equal(accepted.run.id,repeated.run.id);
    await wait(1); complete();
    const finished=await settled(m);
    assert.equal(count,1); assert.equal(finished.status,'blocked'); assert.equal(finished.total,881);
    const all=m.sources({limit:2}), next=m.sources({limit:2,before:all.nextBefore});
    assert.equal(all.total,881); assert.ok(next.items.every(r=>r.rowId<all.nextBefore));
    assert.equal(m.sources({q:'deepseek',status:'候选验证失败'}).items[0].candidateStatus,'候选验证失败');
    assert.equal(m.sources({q:"%' OR 1=1 --"}).total,0);
    assert.throws(()=>m.sources({scanId:999999}),{status:404});
    assert.equal(m.scans({status:'blocked',q:'failed'}).items.length,1);
    m.configure({scanEnabled:false,scanIntervalHours:2});
    assert.ok(m.logs({level:'warn',category:'updates',q:'兼容性'}).items.length);
    await m.close();
    m=createOpsMonitor(options);
    assert.equal(m.overview().config.scanEnabled,false); assert.equal(m.overview().config.scanIntervalHours,2);
    assert.equal(m.sources({scanId:finished.id,q:'fixture-880'}).items[0].id,'npm:fixture-880');
    m.start(); await wait(20); assert.equal(count,1);
  } finally { await m.close(); }
});

test('健康采样合并、异常和恢复记日志，趋势可覆盖全天；过期样本、日志与快照按天清理',async t=>{
  let at=clock, calls=0, broken=false;
  const options={directory:await temp(t),now:()=>at,seedReportPath:false,env:{PLAYER_OPS_RETENTION_DAYS:'1'},
    sampleHealth:async()=>{calls++; if (broken) throw Error('private input'); return health;},
    runScan:async({runKey})=>({report:report(runKey),code:0})};
  const m=createOpsMonitor(options);
  try {
    const first=await Promise.all([m.triggerSample(),m.triggerSample()]);
    assert.equal(calls,1); assert.equal(first[0].id,first[1].id); assert.equal(first[0].status,'ok');
    m.triggerScan(); await settled(m);
    for (let i=1;i<=8;i++) {at+=3600000; broken=i===5; await m.triggerSample();}
    assert.ok(m.logs({category:'health',level:'error'}).items.length);
    assert.doesNotMatch(JSON.stringify(m.logs({})),/private input/);
    const trend=m.samples({range:'24h',bucket:true,limit:8});
    assert.ok(trend.items.length>=3 && trend.items.length<=8);
    assert.ok(Date.parse(trend.items[0].at)-Date.parse(trend.items.at(-1).at)>=4*3600000);
    const two=m.samples({limit:2});
    assert.ok(m.samples({before:two.nextBefore,limit:2}).items[0].id<two.nextBefore);
    at+=25*3600000; await m.triggerSample();
    assert.equal(m.samples({}).items.length,1);
    assert.equal(m.sources({}).total,0); assert.equal(m.scans({}).items.length,0);
    assert.ok(m.logs({}).items.every(row=>Date.parse(row.at)>=at-86400000));
  } finally {await m.close();}
});

test('服务自行首扫，重启依据持久记录补扫，关闭自动扫描仍允许手动操作',async t=>{
  const directory=await temp(t); let at=clock, count=0;
  const options={directory,now:()=>at,env:{PLAYER_OPS_SCAN_HOURS:'1'},sampleHealth:async()=>health,seedReportPath:false,
    runScan:async({runKey})=>{count++; return {report:report(runKey),code:0};}};
  let m=createOpsMonitor(options);
  try {
    assert.equal(count,0);
    m.start(); await settled(m); assert.equal(count,1);
    await m.close(); at+=10000; m=createOpsMonitor(options); m.start(); await wait(25); assert.equal(count,1);
    await m.close(); at+=3600000; m=createOpsMonitor(options); m.start();
    const end=Date.now()+5000; while (count<2 && Date.now()<end) await wait(10); await settled(m);
    assert.equal(count,2);
    m.configure({scanEnabled:false,scanIntervalHours:24});
    assert.equal(m.overview().nextScanAt,null);
    assert.equal(m.triggerScan().accepted,true); await settled(m); assert.equal(count,3);
  } finally { await m.close(); }
});

test('超时、中途停机、进程硬退出以及已经发布的快照有不同的恢复结果',async t=>{
  const directory=await temp(t), env={PLAYER_OPS_SCAN_TIMEOUT_SECONDS:'1'};
  const options={directory,env,seedReportPath:false,sampleHealth:async()=>health,runScan:({signal})=>
    new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))};
  let m=createOpsMonitor(options);
  m.triggerScan(); assert.equal((await settled(m)).status,'timed_out');
  m.triggerScan(); await wait(10); await m.close();
  m=createOpsMonitor(options); assert.equal(m.overview().latestScan.status,'interrupted'); await m.close();
  let raw=openOpsStore(directory);
  raw.begin(clock,'scheduled','old-key'); raw.close();
  m=createOpsMonitor(options); assert.equal(m.overview().latestScan.status,'interrupted'); await m.close();
  raw=openOpsStore(directory); raw.begin(clock,'scheduled','published-key'); raw.close();
  const out=join(directory,'upstreams'); await mkdir(out,{recursive:true});
  await writeFile(join(out,'report.json'),JSON.stringify(report('published-key')));
  m=createOpsMonitor(options); assert.equal(m.overview().latestScan.status,'completed'); assert.equal(m.sources({}).total,1);
  await m.close();
});

test('子进程只读扫描，验证对应的运行编号，不依赖 gh，也不透传私密应用环境变量',async t=>{
  const out=await temp(t),script=join(out,'scanner.mjs');
  await writeFile(script,`import {writeFileSync} from 'node:fs';import {join} from 'node:path';
    if (process.env.TEST_PRIVATE_PLAYER_PASSWORD) process.exit(9);
    if (process.env.PLAYER_UPSTREAM_RECEIPTS_DIR !== ${JSON.stringify(resolve(out,'receipts'))}) process.exit(8);
    const data=${JSON.stringify(report(''))}; data.runId=process.env.PLAYER_UPSTREAM_RUN_ID;
    writeFileSync(join(process.env.PLAYER_UPSTREAM_OUTPUT_DIR,'report.json'),JSON.stringify(data));
    if(process.connected) process.disconnect();
  `);
  // Service and mounted source can have different working directories.
  const mounted = join(out, 'checkout');
  await mkdir(join(mounted, 'scripts'), {recursive:true});
  await writeFile(join(mounted, 'scripts/upstream-sources.json'), '[]');
  const receipts = relative(process.cwd(), join(out, 'receipts'));
  const args={env:{TEST_PRIVATE_PLAYER_PASSWORD:'private',PLAYER_UPSTREAM_RECEIPTS_DIR:receipts},sourceRoot:mounted,outputDir:out,script,runKey:'child-key',signal:AbortSignal.timeout(2500)};
  assert.equal((await runUpstreamScan(args)).report.runId,'child-key');
  await writeFile(script,"if(process.connected)process.disconnect();");
  await assert.rejects(runUpstreamScan({...args,runKey:'different-key'}),/匹配的快照/);
  await assert.rejects(runUpstreamScan({...args,sourceRoot:out}),/完整源码/);
});

test('手动操作键对管理员隔离，合并在途运行，重启及清理历史后也只返回原运行',async t=>{
  let at=clock, runs=0;
  const args={directory:await temp(t),sampleHealth:async()=>health,seedReportPath:false,now:()=>at,
    env:{PLAYER_OPS_RETENTION_DAYS:'1'},runScan:async({runKey})=>{runs++;return {report:report(runKey),code:0};}};
  const a={actorId:'actor-a',requestKey:'same-key'}, b={actorId:'actor-b',requestKey:'same-key'};
  let m=createOpsMonitor(args);
  try {
    assert.throws(()=>m.triggerScan({actorId:'actor-a'}),{status:400});
    const first=m.triggerScan(a), second=m.triggerScan({...a,requestKey:'another-key'});
    assert.equal(second.run.id,first.run.id); assert.equal(second.coalesced,true); assert.equal(second.replayed,false);
    await settled(m);
    assert.equal(m.triggerScan(a).replayed,true);
    assert.equal(m.triggerScan({...a,requestKey:'another-key'}).run.status,'completed');
    const other=m.triggerScan(b); assert.notEqual(other.run.id,first.run.id); await settled(m);
    await m.close(); m=createOpsMonitor(args);
    assert.equal(m.triggerScan(a).run.id,first.run.id);
    at+=2*86400000; await m.triggerSample();
    const expired=m.triggerScan(a);
    assert.equal(expired.run.id,first.run.id); assert.equal(expired.run.expired,true); assert.equal(runs,2);
    assert.equal(m.scans({}).items.length,0);
  } finally {await m.close();}
});

test('初次导入会提供扫描差异基线；后续候选验证从共享维护目录重新读取并编入历史',async t=>{
  const dir=await temp(t), receipts=join(dir,'dsh');
  await mkdir(receipts);
  const seedPath=join(dir,'report.json'), seed=report('',5), directory=join(dir,'instance');
  await writeFile(seedPath,JSON.stringify(seed));
  const latest='2.0.0', old='1.0.0';
  const scan=async({outputDir,runKey})=>{
    assert.equal(JSON.parse(await readFile(join(outputDir,'report.json'),'utf8')).rows.length,5);
    const data=report(runKey,6);
    data.dsh={target:latest,...candidateReceipts([receipts],latest)};
    return {report:data,code:0};
  };
  const m=createOpsMonitor({directory,sampleHealth:async()=>health,now:()=>clock,seedReportPath:seedPath,runScan:scan});
  try {
    assert.equal(m.overview().latestScan.trigger,'import');
    m.triggerScan(); await settled(m);
    const first=m.sources({}).dsh;
    assert.deepEqual(first.candidates,[]);
    const date=new Date(clock+60000).toISOString();
    for (const target of [latest,old]) await writeFile(join(receipts,target+'.attempt.json'),
      JSON.stringify({target,status:'failed',checkedAt:date}));
    m.triggerScan(); await settled(m);
    const after=m.sources({});
    assert.equal(after.dsh.attempt.checkedAt,date);
    assert.equal(after.dsh.candidates.length,2);
    assert.equal(after.items.find(r=>r.type==='dsh').candidateStatus,'候选验证失败');
    assert.equal(dshDifference(first,after.dsh).length,1);
  } finally {await m.close();}
});
