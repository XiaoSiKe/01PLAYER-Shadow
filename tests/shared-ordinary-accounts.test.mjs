import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {symlinkSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createCommunityApi} from '../community/server/community-api.mjs';
import {createSuite} from '../server/api.mjs';
import {reconcileOrdinaryPlayers} from '../deploy/import-ordinary-players.mjs';

test('普通账号跨站登录同一 ID，改密撤销两站会话，两站管理权限独立',async t=>{
 const root=mkdtempSync(join(tmpdir(),'shared-player-check-')),index=join(root,'players.idx'),dataFile=join(root,'website.json');
 const credential={email:'site-admin@example.test',password:randomUUID()};
 const real=process.env.SHADOW_WEBSITE_TEST_ROOT;
 const create=real?(await import(pathToFileURL(join(real,'server/community-api.mjs')))).createCommunityApi:createCommunityApi;
 const site=create({dataFile,playerIndexFile:index,adminEmail:credential.email,adminPassword:credential.password,secure:true});
 const project=()=>{if(real)return;const {instanceId,users,sessions}=JSON.parse(readFileSync(dataFile));
  const ordinary=users.filter(u=>u.role==='player' && (!u.status||u.status==='active'));
  writeFileSync(index+'.tmp',JSON.stringify({version:1,instanceId,users:ordinary.map(({id,email,name,accountRevision})=>({id,email,name,accountRevision:accountRevision??0})),
    sessions:sessions.filter(s=>ordinary.some(u=>u.id===s.userId))}),{mode:0o600});renameSync(index+'.tmp',index);};
 project();
 const primary=createServer(async(req,res)=>{await site(req,res,()=>{res.writeHead(404);res.end();});project();});
 await new Promise(r=>primary.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+primary.address().port;
 const admin={email:'shadow-admin@example.test',password:randomUUID()};
 const suite=createSuite({env:{PLAYER_DATA_DIR:join(root,'shadow'),COMMUNITY_ADMIN_EMAIL:admin.email,COMMUNITY_ADMIN_PASSWORD:admin.password,
   SHADOW_PLAYER_INDEX:index,SHADOW_ACCOUNT_ORIGIN:origin,SHADOW_ACCOUNT_INSTANCE:site.instanceId}});
 const secondary=createServer((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
 await new Promise(r=>secondary.listen(0,'127.0.0.1',r));const shadow='http://127.0.0.1:'+secondary.address().port;
 t.after(async()=>{for(const srv of [secondary,primary]){srv.closeAllConnections();await new Promise(r=>srv.close(r));}await suite.close();site.close();rmSync(root,{recursive:true,force:true});});
 async function api(base,path,body,cookie='',expected=200) {
  const req=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{Cookie:cookie,Origin:base===origin?base.replace('http:','https:'):base,
    'X-Player-Request':'1','X-Community-Request':'1','Content-Type':'application/json','Idempotency-Key':randomUUID()},...(body&&{body:JSON.stringify(body)})});
  const out=await req.json();assert.equal(req.status,expected,path+' '+(out.error||''));return {out,cookie:req.headers.getSetCookie()[0]?.split(';')[0]};
 }
 const account={name:'普通玩家',email:'ordinary@example.test',password:randomUUID()};
 const {out:created,cookie:first}=await api(shadow,'community/register',account);
 const {cookie:other,out:login}=await api(origin,'community/login',account);
 assert.equal(created.user.id,login.user.id);
 await api(shadow,'player/v1/domains/task.save',{title:'原账号计划'},first);
 await api(shadow,'player/v1/ops/overview',null,first,403);
 const {cookie:localAdmin}=await api(shadow,'community/login',admin);
 assert.equal((await api(shadow,'community/session',null,localAdmin)).out.user.role,'admin');
 await api(origin,'community/login',admin,'',401);
 const {cookie:siteAdmin}=await api(origin,'community/login',credential);
 await api(shadow,'community/login',credential,'',401);
 assert.equal((await api(shadow,'community/session',null,siteAdmin)).out.user,null);
 assert.equal((await api(origin,'community/session',null,localAdmin)).out.user,null);
 const replacement=randomUUID();
 await api(origin,'community/account/password',{currentPassword:account.password,newPassword:replacement},other);
 assert.equal((await api(shadow,'community/session',null,first)).out.user,null);
 const {cookie:again}=await api(shadow,'community/login',{...account,password:replacement});
 assert.ok((await api(shadow,'player/v1/state',null,again)).out.domains.tasks.some(task=>task.title==='原账号计划'));
 const second={name:'官网玩家',email:'reverse@example.test',password:randomUUID()};
 const reverse=await api(origin,'community/register',second);assert.equal((await api(shadow,'community/login',second)).out.user.id,reverse.out.user.id);
 await api(shadow,'community/account/profile',{name:'共用昵称'},again);
 assert.equal((await api(origin,'community/login',{...account,password:replacement})).out.user.name,'共用昵称');
 await api(shadow,'community/account/password',{currentPassword:replacement,newPassword:account.password},again);
 assert.equal((await api(origin,'community/login',account)).out.user.id,created.user.id);
});

test('导入普通玩家保留原 ID 并拒绝冲突，已注销的官网管理员不会被导回',()=>{
 const web={demo:false,instanceId:'w',deletedUserIds:['admin'],users:[],events:['website data']};
 const player={id:'ordinary',name:'共用玩家',email:'user@example.test',password:'fixture',role:'player'};
 const shadow={demo:false,instanceId:'s',users:[{id:'admin',email:'local-admin@example.test',role:'admin'},player]};
 shadow.users[1]={...player,identity:'head',accountHistory:['local grant']};
 const result=reconcileOrdinaryPlayers(web,shadow);
 assert.deepEqual(result.next.users,[player]);assert.deepEqual(result.next.events,web.events);assert.deepEqual(result.next.deletedUserIds,['admin']);
 assert.equal(reconcileOrdinaryPlayers(result.next,shadow).added,0);
 assert.throws(()=>reconcileOrdinaryPlayers({...web,deletedUserIds:['ordinary']},shadow),/冲突/);
});


test('经 current 软链接启动导入工具也必须实际写入并返回可核验数量', t=>{
 const dir=mkdtempSync(join(tmpdir(),'ordinary-cli-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 symlinkSync(dirname(fileURLToPath(new URL('../deploy/import-ordinary-players.mjs',import.meta.url))),join(dir,'current'),'dir');
 const site=join(dir,'website.json'),source=join(dir,'shadow.json');
 const account={id:'test-player',role:'player',name:'普通玩家',email:'ordinary@example.test',password:'fixture'};
 writeFileSync(site,JSON.stringify({instanceId:'site',demo:false,users:[]}));
 writeFileSync(source,JSON.stringify({instanceId:'shadow',demo:false,users:[account]}));
 const run=(...args)=>JSON.parse(execFileSync(process.execPath,[join(dir,'current/import-ordinary-players.mjs'),site,source,...args],{encoding:'utf8'}));
 assert.equal(run().added,1);assert.equal(run('--apply').added,1);
 assert.deepEqual(JSON.parse(readFileSync(site)).users,[account]);assert.equal(run().added,0);
});
