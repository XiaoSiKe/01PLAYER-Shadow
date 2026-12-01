import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {createSuite} from '../server/api.mjs';
import {lockDirectory} from '../server/directory-lock.mjs';

for (const fault of ['locked','corrupt','config']) {
  test('运维故障不阻断玩家服务，修复后可重新启动监测 · '+fault,async t=>{
    const directory=mkdtempSync(join(tmpdir(),'shadow-ops-recovery-'));
    const opsDirectory=join(directory,'operations'), file=join(opsDirectory,'operations.sqlite');
    mkdirSync(opsDirectory,{recursive:true});
    const env={PLAYER_DATA_DIR:directory,PLAYER_OPS_SCAN_ENABLED:'0',PLAYER_OPS_METRICS_TOKEN:randomUUID(),
      COMMUNITY_ADMIN_EMAIL:'ops-recovery@fixture.test',COMMUNITY_ADMIN_PASSWORD:'temporary-test-password'};
    let release;
    if (fault==='locked') release=lockDirectory(opsDirectory);
    if (fault==='corrupt') writeFileSync(file,'synthetic damaged monitoring database');
    if (fault==='config') env.PLAYER_OPS_SAMPLE_SECONDS='bad-interval';
    const suite=createSuite({env,opsOptions:{seedReportPath:false,retryMs:60}});
    const server=createServer((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    t.after(async()=>{
      await new Promise(resolve=>server.close(resolve));
      try {await suite.close();} finally {release?.();rmSync(directory,{recursive:true,force:true});}
    });
    assert.equal(suite.startOperations(),false);
    let cookie='';
    async function api(path,body) {
      const response=await fetch(origin+'/api/'+path,{
        method:body===undefined?'GET':'POST',
        headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-Player-Request':'1','X-Community-Request':'1','Idempotency-Key':randomUUID()},
        ...(body!==undefined && {body:JSON.stringify(body)}),
      });
      if (response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
      return {status:response.status,data:await response.json(),retry:response.headers.get('retry-after')};
    }
    assert.equal((await api('community/login',{email:env.COMMUNITY_ADMIN_EMAIL,password:env.COMMUNITY_ADMIN_PASSWORD})).status,200);
    const failed=await api('player/v1/ops/overview');
    assert.equal(failed.status,503); assert.ok(Number(failed.retry)>=1);
    assert.match(failed.data.error,fault==='locked'?/占用/:fault==='corrupt'?/完整性/:/PLAYER_OPS_SAMPLE_SECONDS/);
    assert.ok(!failed.data.error.includes(directory));
    const scrape=await fetch(origin+'/api/player/v1/ops/metrics',{headers:{Authorization:'Bearer '+env.PLAYER_OPS_METRICS_TOKEN}});
    assert.equal(scrape.status,503); await scrape.arrayBuffer();
    const task=await api('player/v1/domains/task.save',{title:'运维维修期间提交的待办'});
    assert.equal(task.status,200);
    assert.equal((await api('player/v1/shadow/task?id='+task.data.id)).data.title,'运维维修期间提交的待办');

    if (fault==='locked') {release();release=undefined;}
    if (fault==='corrupt') {
      assert.equal(readFileSync(file,'utf8'),'synthetic damaged monitoring database');
      renameSync(file,file+'.preserved');
    }
    if (fault==='config') {
      env.PLAYER_OPS_SAMPLE_SECONDS='60';
      assert.equal(suite.startOperations(),true);
    }
    const deadline=Date.now()+4000;
    let overview;
    do {
      await wait(60);
      overview=await api('player/v1/ops/overview');
    } while ((!overview.data.sample || overview.status===503) && Date.now()<deadline);
    assert.equal(overview.status,200); assert.ok(overview.data.sample?.at);
    if (fault==='corrupt') assert.ok(existsSync(file+'.preserved'));

    if (fault==='locked') {
      const blocker=new DatabaseSync(file);
      try {
        blocker.exec('BEGIN IMMEDIATE');
        assert.equal((await api('player/v1/ops/config',{scanEnabled:false,scanIntervalHours:5})).status,503);
        assert.equal((await api('player/v1/shadow/task?id='+task.data.id)).status,200);
      } finally {blocker.close();}
    }
    await suite.stopOperations();
    assert.equal((await api('player/v1/ops/overview')).status,503);
    await wait(90);
    const lock=lockDirectory(opsDirectory); lock();
  });
}
