import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';

test('临时账号从已发送语音到确认、导出及删除，未授权城市不会请求天气', async t => {
  const dir = mkdtempSync(join(tmpdir(),'shadow-rhythm-'));
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir,PLAYER_DEMO:'0'}});
  const server = createServer((req,res) => suite.handle(req,res,() => { res.writeHead(404); res.end(); }));
  await new Promise(ready => server.listen(0,'127.0.0.1',ready));
  t.after(async () => {
    await new Promise(done => server.close(done));
    suite.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  async function api(path,body,{status=200,key=randomUUID(),identity}={}) {
    const url = path.startsWith('community/') ? '/api/' + path : '/api/player/v1/' + path;
    const res = await fetch(origin+url,{
      method: body === undefined ? 'GET' : 'POST',
      headers: { Cookie:cookie,Origin:origin,'Content-Type':'application/json','X-Player-Request':'1','X-Community-Request':'1',
        'Idempotency-Key':key,'X-Player-Timezone':'Asia/Shanghai',...(identity && {'X-Player-Identity':identity}) },
      ...(body !== undefined && {body:JSON.stringify(body)}),
    });
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    const result = await res.json();
    assert.equal(res.status,status,JSON.stringify(result));
    return result;
  }
  await api('rhythm/state',undefined,{status:401});
  const login = {email:'rhythm@fixture.test',password:'testing-only-sample-password'};
  const {user} = await api('community/register',{name:'测试玩家',...login});
  const defaults = await api('rhythm/state');
  assert.equal(defaults.settings.enabled,false);
  assert.equal(defaults.timezone,'Asia/Shanghai');
  assert.equal((await api('rhythm/weather')).weather,null);
  assert.equal((await api('export')).records.rhythm.settings,null);
  await api('rhythm/regions?q=12345',undefined,{status:400});
  const {regions} = await api('rhythm/regions?q=' + encodeURIComponent("Xi'an"));
  const city = regions.find(r => r.key === 'geo-1790630');
  assert.match(city.label,/西安/);
  await api('profile/save',{version:0,timezone:'Pacific/Auckland'});
  await api('rhythm/settings',{...defaults.settings,enabled:true,regionKey:city.key,grants:{...defaults.settings.grants,voice:true}});
  await api('rhythm/state',undefined,{status:401,identity:'other-player'});
  const reopened = await api('rhythm/state');
  assert.equal(reopened.timezone,'Pacific/Auckland');
  assert.deepEqual(reopened.regions.find(r => r.key === reopened.settings.regionKey),city);
  const typed = '新建待办：🏃\n', speech = '我今晚很有压力，需要整理材料。', citation = '\n飞书资料：他人原文';
  const voiceSource = {sessionId:randomUUID(),model:'X-ASR-480ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3'};
  const source = { ...voiceSource,span:{start:typed.length,end:typed.length+speech.length} };
  const msg = {scopes:['agenda'],allowWrite:false,text:typed+speech+citation,after:0,conversationId:randomUUID()};
  await api('shadow/send',{...msg,voiceSource:{...source,span:{start:0,end:999}}},{status:400});
  const {turn} = await api('shadow/send',{...msg,voiceSource:source});
  assert.deepEqual(turn.attachments.voiceSource,source);
  const body = {sourceKind:'turn',sourceId:turn.seq,sourceVersion:1,quote:'今晚很有压力',kind:'stress'};
  await api('rhythm/observe',{...body,quote:'他人原文'},{status:400});
  const old = await api('shadow/send',{...msg,conversationId:randomUUID(),voiceSource});
  assert.deepEqual(old.turn.attachments.voiceSource,voiceSource);
  await api('rhythm/observe',{...body,sourceId:old.turn.seq},{status:404});
  const args = {text:msg.text,scopes:['agenda'],mode:'local',voiceSource:source};
  const job = await api('shadow/delegate',args);
  assert.deepEqual((await api('shadow/job?id='+job.id)).voiceSource,source);
  const jobRequest = {...body,sourceKind:'job',sourceId:job.id};
  await api('rhythm/observe',{...jobRequest,quote:'他人原文'},{status:400});
  const fromJob = await api('rhythm/observe',jobRequest);
  await api('rhythm/review',{...fromJob,action:'withdraw'});
  const candidate = await api('rhythm/observe',body,{key:'observe-once'});
  assert.equal((await api('rhythm/observe',body,{key:'observe-once'})).id,candidate.id);
  assert.equal((await api('rhythm/state')).observations.length,1);
  await api('rhythm/review',{...candidate,action:'confirm'});
  const archived = (await api('export')).records.rhythm;
  assert.equal(archived.observations[0].quote,body.quote);
  assert.equal(archived.observations[0].status,'confirmed');
  const receipt = suite.db.prepare("SELECT response FROM command_receipts WHERE owner_id=? AND request_key='observe-once'").get(user.id);
  assert(!receipt.response.includes(body.quote));
  const sel = archived.observations[0];
  await api('rhythm/review',{id:sel.id,version:sel.version,action:'withdraw'});
  assert.equal((await api('rhythm/state')).plan.windDownMinutes,30);
  const savedObservation = await api('rhythm/observe',jobRequest);
  await api('rhythm/review',{...savedObservation,action:'confirm'});
  assert.equal((await api('rhythm/state')).observations[0].sourceId,job.id);
  const newPassword = 'updated-fixture-password';
  await api('community/account/password',{currentPassword:login.password,newPassword});
  await api('rhythm/state',undefined,{status:401});
  await api('community/login',{email:login.email,password:newPassword});
  assert.deepEqual((await api('rhythm/state')).observations,[]);
  const [afterChange, revokedJob] = await Promise.all([api('export'),api('shadow/job?id='+job.id)]);
  assert.deepEqual(afterChange.records.rhythm.observations,[]);
  assert.equal(revokedJob.state,'revoked');
  assert.equal(revokedJob.text,'');
  await api('rhythm/clear',{version:archived.settings.version});
  assert.deepEqual((await api('export')).records.rhythm,{settings:null,observations:[]});
  assert.equal((await api('rhythm/state')).plan,null);
});
