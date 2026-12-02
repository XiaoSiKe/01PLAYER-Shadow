import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { loadKey } from '../server/secrets.mjs';
import { saveProvider } from '../server/model-providers.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import { createSuite } from '../server/api.mjs';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { createWhoop, verifyWhoopKey } from '../server/whoop.mjs';

const config = { WHOOP_CLIENT_ID:'client', WHOOP_CLIENT_SECRET:'service-only', WHOOP_REDIRECT_URI:'https://shadow.example/api/player/v1/whoop/callback' };
const options = { categories:['sleep'], autoSync:false, saveCopy:true };
function upstream() {
  const state = { scopes:'read:sleep', requests:[], generation:0 };
  state.fetch = async (url, opts) => {
    assert.equal(url.origin, 'https://api.prod.whoop.com');
    assert.equal(opts.redirect, 'error');
    state.requests.push(url.pathname);
    if (url.pathname.endsWith('/token')) {
      assert.equal(opts.body.get('client_secret'), 'service-only');
      if (opts.body.get('grant_type') === 'refresh_token') {
        assert.equal(opts.body.get('refresh_token'), 'private-refresh-' + state.generation);
      } else { assert.equal(opts.body.get('code'),'sample-code'); }
      const n = ++state.generation;
      return Response.json({ token_type:'Bearer', access_token:'private-access-' + n, scope:state.scopes,
        expires_in: 3600, ...(state.scopes.includes('offline') && { refresh_token:'private-refresh-' + n }) });
    }
    assert.equal(opts.headers.Authorization, 'Bearer private-access-' + state.generation);
    if (url.pathname === '/developer/v2/user/access') {
      assert.equal(opts.method,'DELETE');
      return new Response(null,{status:204});
    }
    assert.equal(url.pathname,'/developer/v2/activity/sleep');
    assert.ok(url.searchParams.get('start') && url.searchParams.get('end'));
    if (state.sleep) { state.started(); await state.sleep; }
    const id = url.searchParams.has('nextToken') ? 'sleep-2' : 'sleep-1';
    return Response.json({ records:[{ id,start:state.recordTime || new Date().toISOString(),score_state:'SCORED',score:{sleep_performance_percentage:88},private_extra:'not retained' }],
      next_token:id==='sleep-1' ? 'page-two' : null });
  };
  return state;
}
test('WHOOP HTTP OAuth binds the current player, projects only granted metrics and supports export, disconnect and deletion', async t => {
  const dir=mkdtempSync(join(tmpdir(),'shadow-whoop-')), remote=upstream();
  const suite = createSuite({ env:{ ...config, PLAYER_DATA_DIR:dir, COMMUNITY_ADMIN_EMAIL:'admin@testing.local', COMMUNITY_ADMIN_PASSWORD:'testing-password-2026' }, whoopFetch:remote.fetch });
  const server=http.createServer((req,res) => suite.handle(req,res,()=>res.writeHead(404).end()));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async()=>{ server.closeAllConnections();await new Promise(ok=>server.close(ok));suite.close();rmSync(dir,{recursive:true,force:true}); });
  const origin='http://127.0.0.1:'+server.address().port;
  async function player(name) {
    let cookie;
    async function api(route,body,status=200) {
      const response=await fetch(origin+'/api/'+(route.startsWith('community/') ? route : 'player/v1/'+route),{
        method:body===undefined?'GET':'POST',redirect:'manual',headers:{ Origin:origin,Cookie:cookie||'',
          'X-Player-Request':'1','X-Community-Request':'1','Content-Type':'application/json','Idempotency-Key':randomUUID() },
        ...(body!==undefined && {body:JSON.stringify(body)}),
      });
      if (response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
      if (status===303) {assert.equal(response.status,status);return response.headers.get('location');}
      const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;
    }
    await api('community/register',{name,email:name+'@example.test',password:'local-fixture-password'});
    return api;
  }
  const a=await player('alice'), b=await player('beatrice');
  const modelProvider=await shadowProvider(t);
  const begin=async()=>new URL((await a('whoop/start',options)).authorizationUrl);
  const callback=(client,url)=>client('whoop/callback?'+new URLSearchParams({state:url.searchParams.get('state'),code:'sample-code'}),undefined,303);
  await a('whoop/start',{...options,saveCopy:false},400);
  const auth=await begin();
  assert.equal(auth.searchParams.get('scope'),'read:sleep');
  assert.match(await callback(b,auth),/whoop=invalid/);
  assert.match(await callback(a,auth),/whoop=connected/);
  assert.match(await callback(a,auth),/whoop=invalid/);
  const status=await a('whoop/status');
  assert.equal(status.copy,null);assert.equal(status.autoSync,false);
  assert.equal((await a('whoop/sync',{grant:status.generation})).count,2);
  const archive=await a('export'), other=await b('export');
  assert.equal(archive.records.whoop.records.length,2);assert.equal(other.records.whoop,null);
  assert.doesNotMatch(JSON.stringify(archive),/private-access|private-refresh|not retained/);
  assert.doesNotMatch(suite.db.prepare('SELECT content FROM whoop_copies').get().content,/sleep-1/);
  const copied = archive.records.whoop, record = copied.records[0];
  const ref = { id:record.id,category:record.category,syncedAt:copied.syncedAt,grant:status.generation };
  assert.deepEqual(status.uses,{notice:false,model:false,friends:false});
  assert.equal((await a('state')).whoopNotice,null);
  await a('whoop/excerpt',{ref,purpose:'model'},403);
  await a('whoop/excerpt',{ref,purpose:'friends'},403);
  await a('whoop/uses',{grant:status.generation,purpose:'notice',enabled:true});
  const notice=(await a('state')).whoopNotice;
  assert.equal(notice.category,'sleep');assert.doesNotMatch(notice.text,/88/);
  assert.equal((await b('state')).whoopNotice,null);
  await a('whoop/uses',{grant:status.generation,purpose:'model',enabled:true});
  const model=await a('whoop/excerpt',{ref,purpose:'model'});
  assert.match(model.text,/睡眠表现 88%/);
  await a('whoop/excerpt',{ref,purpose:'friends'},403);
  await b('whoop/excerpt',{ref,purpose:'model'},403);
  saveProvider(suite.db,loadKey(dir),{name:'模型验收',baseURL:modelProvider.url+'/v1',apiKey:'fixture-shadow-token',protocol:'chat',models:['shadow-fixture']});
  const conversationId=randomUUID();
  const sendModel={conversationId,after:0,mode:'model',scopes:[],useHistory:true,providerRevision:(await a('state')).config.providerRevision};
  const sensitive=await a('shadow/send',{...sendModel,text:model.text+' · 分组暗号仅本次',whoopRefs:[ref],feishuExcerpt:true});
  assert.match(JSON.stringify(modelProvider.requests),/睡眠表现 88%/);
  await a('whoop/uses',{grant:status.generation,purpose:'model',enabled:false});
  await a('shadow/send',{conversationId:randomUUID(),after:0,mode:'local',text:model.text,scopes:[],whoopRefs:[ref]},403);
  const sentCount=modelProvider.requests.length;
  const ordinary=await a('shadow/send',{...sendModel,after:sensitive.turn.seq,text:'分组暗号是公开的'});
  await a('shadow/send',{...sendModel,after:ordinary.turn.seq,text:'查找本聊天中的约定'});
  const replayed=JSON.stringify(modelProvider.requests.slice(sentCount));
  assert.match(replayed,/分组暗号是公开的/);assert.doesNotMatch(replayed,/睡眠表现 88%|分组暗号仅本次/);
  assert.match(JSON.stringify(await a('shadow/history?conversationId='+conversationId)),/睡眠表现 88%/);
  await a('whoop/uses',{grant:status.generation,purpose:'friends',enabled:true});
  const friend=await a('whoop/excerpt',{ref,purpose:'friends'});
  const post={audience:'friends',text:friend.text,whoopRef:ref};
  await a('domains/square.publish',{...post,audience:'square'},403);
  await a('whoop/uses',{grant:status.generation,purpose:'friends',enabled:false});
  await a('domains/square.publish',post,403);
  await a('whoop/uses',{grant:status.generation,purpose:'friends',enabled:true});
  await a('domains/square.publish',post);
  assert.equal((await b('square?audience=square')).rows?.length || 0,0);
  await a('whoop/disconnect',{grant:status.generation});
  assert.equal((await a('whoop/status')).copy.records.length,2);
  await a('whoop/sync',{},403);
  await a('whoop/delete',{revision:'stale'},409);
  await a('whoop/delete',{revision:copied.revision});
  assert.equal((await a('export')).records.whoop,null);
  remote.scopes='read:sleep read:profile';
  assert.match(await callback(a,await begin()),/whoop=failed/);
  assert.equal((await a('whoop/status')).state,'disconnected');
});

test('WHOOP background jobs rotate offline tokens, suspend on account changes and respect concurrent deletion', async t => {
  const db=openStore(':memory:'), key=randomBytes(32), remote=upstream();
  let time=Date.parse('2026-12-01T12:00:00Z'), revision=0;
  const service=createWhoop({db,key,env:config,transport:remote.fetch,accountRevision:()=>revision,clock:()=>time});
  t.after(()=>{service.close();db.close();});
  const noCheck=()=>{};
  const auth=new URL((await service.action('start','alice','tab',{...options,autoSync:true},noCheck)).authorizationUrl);
  remote.recordTime=new Date(time).toISOString();
  remote.scopes=auth.searchParams.get('scope');assert.equal(remote.scopes,'read:sleep offline');
  auth.searchParams.set('code','sample-code');
  assert.equal(await service.callback('alice','tab',auth.searchParams,noCheck,()=>ensurePlayer(db,'alice')),'connected');
  await service.tick();assert.equal(service.copy('alice').records.length,2);
  const grant=service.status('alice').generation;
  await service.action('uses','alice','tab',{grant,purpose:'notice',enabled:true},noCheck);
  assert.ok(service.notice('alice','UTC'));
  const calls=remote.requests.length;await service.tick();assert.equal(remote.requests.length,calls);
  time+=5*3600000; await service.tick();assert.equal(remote.generation,2);
  verifyWhoopKey(db,key,false);assert.throws(()=>verifyWhoopKey(db,randomBytes(32),true));
  time+=5*3600000;revision++; const paused=remote.requests.length;await service.tick();assert.equal(remote.requests.length,paused);
  revision--;
  let release;remote.sleep=new Promise(resolve=>{release=resolve;});
  const began=new Promise(resolve=>{remote.started=resolve;});
  const read=service.action('sync','alice','tab',{grant},noCheck);
  await began;await service.action('delete','alice','tab',{grant,revision:service.copy('alice').revision},noCheck);release();
  await assert.rejects(read);assert.equal(service.copy('alice'),null);
  const ctx = service.status('alice');assert.equal(ctx.autoSync,true);
  await service.action('pause','alice','tab',{grant},noCheck);
  assert.equal(service.status('alice').autoSync,false);
  const noMoreAuto=remote.requests.length;time+=24*3600000;await service.tick();
  assert.equal(remote.requests.length,noMoreAuto);
  assert.equal(service.notice('alice','UTC'),null);
  await assert.rejects(service.action('sync','alice','tab',{grant},noCheck));
  const upgrade=new URL((await service.action('start','alice','tab',{...options,autoSync:true,replacementKey:service.status('alice').replacementKey},noCheck)).authorizationUrl);
  assert.equal(upgrade.searchParams.get('scope'),'read:sleep offline');
  upgrade.searchParams.set('code','sample-code');
  assert.equal(await service.callback('alice','tab',upgrade.searchParams,noCheck,noCheck),'connected');
  await service.action('disconnect','alice','tab',{grant:service.status('alice').generation},noCheck);
  assert.equal(service.status('alice').state,'disconnected');
});

test('WHOOP reauthorization preserves snapshots, requires a current preview and isolates previous grants', async t => {
  const db=openStore(':memory:'), key=randomBytes(32), remote=upstream();
  const time=Date.parse('2026-12-01T12:00:00Z'), noCheck=()=>{};
  remote.recordTime=new Date(time).toISOString();
  const service=createWhoop({db,key,env:config,transport:remote.fetch,accountRevision:()=>0,clock:()=>time});
  t.after(()=>{service.close();db.close();});
  const act=(name,body)=>service.action(name,'alice','tab',{grant:service.status('alice').generation,...body},noCheck);
  async function begin(body) { return new URL((await act('start',body)).authorizationUrl); }
  async function finish(url, extra={code:'sample-code'}) {
    for (const [k,v] of Object.entries(extra)) url.searchParams.set(k,v);
    return service.callback('alice','tab',url.searchParams,noCheck,()=>ensurePlayer(db,'alice'));
  }
  assert.equal(await finish(await begin(options)),'connected');
  await act('sync',{});await act('uses',{purpose:'model',enabled:true});
  const old=service.status('alice'), row=old.copy.records[0];
  const oldRef={category:row.category,id:row.id,syncedAt:old.copy.syncedAt,grant:old.generation};
  const auto={...options,autoSync:true};
  await assert.rejects(begin(auto),err=>err.status===409);
  const cancelled=await begin({...auto,replacementKey:old.replacementKey});
  assert.equal(await finish(cancelled,{error:'access_denied'}),'cancelled');
  assert.deepEqual(service.status('alice').copy,old.copy);
  assert.ok(service.status('alice').uses.model);
  const rejected=await begin({...auto,replacementKey:old.replacementKey});
  remote.scopes='read:sleep read:profile offline';
  assert.equal(await finish(rejected),'failed');
  assert.deepEqual(service.status('alice').copy,old.copy);
  assert.ok(service.status('alice').uses.model);
  const stale=await begin({...auto,replacementKey:old.replacementKey});
  await act('uses',{purpose:'friends',enabled:true});
  remote.scopes='read:sleep offline';
  assert.equal(await finish(stale),'invalid');
  assert.deepEqual(service.status('alice').copy,old.copy);
  assert.ok(service.status('alice').uses.model);
  const accepted=await begin({...auto,replacementKey:service.status('alice').replacementKey});
  assert.equal(await finish(accepted),'connected');
  const fresh=service.status('alice');
  assert.equal(fresh.copy,null);assert.equal(fresh.previous.length,1);
  for (const [operation,body] of [['uses',{purpose:'model',enabled:true}],['pause',{}],['sync',{}],['disconnect',{}],['forget',{}],['delete',{revision:old.copy.revision}]]) {
    await assert.rejects(act(operation,{grant:old.generation,...body}),err=>err.status===409);
  }
  assert.deepEqual(service.status('alice'),fresh);
  assert.deepEqual(fresh.uses,{notice:false,model:false,friends:false});
  const historic=service.previousCopy('alice',fresh.previous[0].id);
  assert.deepEqual(historic.records,old.copy.records);
  assert.deepEqual(service.exportPrevious('alice'),[historic]);
  assert.throws(()=>service.previousCopy('other',historic.id),err=>err.status===404);
  await act('sync',{});await act('uses',{purpose:'model',enabled:true});
  assert.equal(service.status('alice').copy.syncedAt,oldRef.syncedAt);
  assert.throws(()=>service.excerpt('alice',oldRef,'model'),err=>err.status===409);
  await act('delete-previous',{id:historic.id});
  assert.deepEqual(service.exportPrevious('alice'),[]);
  assert.ok(service.copy('alice'));
});
