import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSuite } from '../server/api.mjs';
import { feishuScopes, feishuWriteScopes } from '../server/feishu-provider.mjs';

async function fixture(t, configured = true) {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-feishu-test-'));
  const cli = join(dir, 'fixture.cjs');
  writeFileSync(cli, `#!/usr/bin/env node
const [api,method,path,flag,query,as,who] = process.argv.slice(2);
if (api!=='api' || method!=='GET' || flag!=='--params' || as!=='--as' || who!=='user' ||
    require('node:fs').realpathSync(process.env.HOME) !== process.cwd() || require('node:fs').realpathSync(process.env.LARKSUITE_CLI_CONFIG_DIR) !== process.cwd() ||
    process.env.FEISHU_APP_SECRET || process.env.LARKSUITE_CLI_APP_SECRET || process.env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN ||
    !process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN.startsWith('fixture:')) process.exit(2);
const p=JSON.parse(query), node={node_token:'node1',space_id:'42',title:'学习纪要',node_type:'origin',obj_type:'docx',obj_token:'doc1'};
let data;
switch(path) {
  case '/open-apis/wiki/v2/spaces':
    data=p.page_token?{items:[],has_more:false}:{items:[{space_id:'42',name:'我的课业'}],has_more:true,page_token:'page2'};break;
  case '/open-apis/wiki/v2/spaces/42/nodes':
    data={items:[node,{...node,node_type:'shortcut',title:'链接'},{...node,space_id:'other',title:'不属于此空间'}]};break;
  case '/open-apis/wiki/v2/spaces/get_node': data={node};break;
  case '/open-apis/docx/v1/documents/doc1/raw_content':data={content:'仅限本人测试阅读 '+process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN.slice(8)};break;
  default:process.exit(3);
}
console.log(JSON.stringify({ok:true,identity:'user',data}));`, { mode: 0o700 });
  const oauth = [], reads = [], control = {};
  const suite = createSuite({ env: {
    PLAYER_DATA_DIR: join(dir, 'private'), COMMUNITY_ADMIN_EMAIL: 'admin@01player.test', COMMUNITY_ADMIN_PASSWORD: 'example-admin-testing-only',
    ...(configured && { FEISHU_APP_ID: 'cli_fixture', FEISHU_APP_SECRET: 'only-the-oauth-server', FEISHU_CLI_PATH: cli,
      FEISHU_REDIRECT_URI: 'https://shadow.example/api/player/v1/feishu/callback' }),
  }, feishuAdapters: {
    async fetchOAuth(url, options) {
      assert.equal(options.redirect, 'error'); assert.equal(options.method, 'POST');
      const body = Object.fromEntries(options.body); oauth.push({ url, body });
      if (url === 'https://accounts.feishu.cn/oauth/v1/revoke') {
        return new Response(control.rejectRevoke ? '{"error":"unavailable"}' : '');
      }
      assert.equal(url, 'https://accounts.feishu.cn/oauth/v3/token');
      assert.equal(body.grant_type, 'authorization_code'); assert.equal(body.client_secret, 'only-the-oauth-server');
      return Response.json({ token_type: 'Bearer', access_token: 'fixture:' + body.code, expires_in: 3600,
        scope: [...feishuScopes,...(body.code.startsWith('publisher') ? feishuWriteScopes : [])].join(' ') + (body.code === 'over-scoped' ? ' im:message' : '') });
    },
    async runCli(exe, args, options) {
      reads.push(args[2]);
      if (control.remote) {
        const data = args.includes('--data') ? args[args.indexOf('--data') + 1] : null;
        let input;
        if (data) {
          assert.equal(data, '@body.json');
          const path = join(options.cwd, 'body.json');
          assert.equal(statSync(path).mode & 0o777, 0o600);
          input = JSON.parse(readFileSync(path,'utf8'));
        }
        const out = await control.remote(args[1],args[2],JSON.parse(args[4]),input);
        return {stdout:JSON.stringify({ok:true,data:out})};
      }
      if (control.wait && args[2].endsWith('raw_content')) { control.started(); await control.wait; }
      return promisify(execFile)(exe, args, options);
    },
  } });
  const server = http.createServer((req,res) => suite.handle(req,res,() => res.writeHead(404).end()));
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await new Promise(ok => server.close(ok)); suite.close(); rmSync(dir, { force: true, recursive: true }); });
  function client() {
    let cookie = '';
    return async (path, body, status = 200, key = randomUUID()) => {
      const res = await fetch(origin + '/api/' + (path.startsWith('community') ? path : 'player/v1/' + path), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
        headers: { Cookie: cookie, Origin: origin, 'x-community-request': '1', 'x-player-request': '1', 'idempotency-key': key, 'content-type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      if (status === 303) { assert.equal(res.status, status); return res.headers.get('location'); }
      const data = await res.json(); assert.equal(res.status, status, JSON.stringify(data)); return data;
    };
  }
  async function register(name) {
    const request = client();
    await request('community/register',{name,email:name+'@example.test',password:'fixture-password-private'});
    return request;
  }
  return { suite, oauth, reads, register, client, control };
}
async function begin(client) { return new URL((await client('feishu/start',{})).authorizationUrl); }
function callback(client, url, code) {
  return client('feishu/callback?' + new URLSearchParams({state:url.searchParams.get('state'),code}),undefined,303);
}
async function bind(client, code) {
  const url = await begin(client);
  assert.match(await callback(client,url,code), /feishu=connected/);
  return url;
}

test('飞书 CLI 仅在本人授权后读取所选空间，私人副本可导出和删除，凭证和正文不进入其他读取入口', async t => {
  const { register,client,oauth,reads,suite,control }=await fixture(t);
  const a=await register('owner'), b=await register('other');
  await client()('feishu/status',undefined,401);
  const start = await begin(a);
  assert.equal(start.origin, 'https://accounts.feishu.cn');
  assert.equal(start.searchParams.get('scope'),feishuScopes.join(' '));
  assert.equal(start.searchParams.get('code_challenge_method'),'S256');
  assert.match(await callback(b,start,'other'),/feishu=invalid/);
  assert.match(await callback(a,start,'owner'),/feishu=connected/);
  assert.equal(createHash('sha256').update(oauth[0].body.code_verifier).digest('base64url'), start.searchParams.get('code_challenge'));
  assert.match(await callback(a,start,'owner'),/feishu=invalid/);
  assert.deepEqual(reads,[]);
  const spaces = await a('feishu/spaces',{}), folder = spaces.rows[0].folder;
  assert.deepEqual((await a('feishu/spaces',{next:spaces.next})).rows,[]);
  const nodes = await a('feishu/nodes',{selection:folder}), selection = nodes.rows[0].document;
  assert.equal(nodes.rows.length,2);assert.equal(nodes.rows[1].document,null);
  assert.equal(reads.some(p=>p.endsWith('raw_content')),false);
  await bind(b,'other');
  await b('feishu/nodes',{selection:folder},400);
  await b('feishu/import',{selection},400);
  await a('feishu/import',{selection:'arbitrary-document-id'},400);
  const key=randomUUID(), saved=await a('feishu/import',{selection},200,key);
  assert.equal((await a('feishu/import',{selection},200,key)).id,saved.id);
  await a('feishu/import',{selection});
  const own=await a('feishu/status'), local=await a('feishu/document?id='+saved.id);
  assert.equal(own.documents.length,1);assert.equal(local.text,'仅限本人测试阅读 owner');
  assert.equal((await a('export')).records.feishu_documents[0].text,local.text);
  assert.deepEqual((await b('export')).records.feishu_documents,[]);
  assert.deepEqual((await a('personal/knowledge')).records,[]);
  await b('feishu/document?id='+saved.id,undefined,404);
  await b('feishu/delete',{id:saved.id},404);
  assert.equal(suite.db.prepare('SELECT COUNT(*) AS n FROM knowledge_documents').get().n,0);
  assert.equal(suite.db.prepare('SELECT text_cipher FROM feishu_documents').get().text_cipher.includes(local.text),false);
  const exposed=JSON.stringify([own,await a('export')]);
  assert.doesNotMatch(exposed,/fixture:owner|only-the-oauth-server|token_cipher|code_verifier/);
  let release;
  const started = new Promise(resolve => control.started = resolve);
  control.wait = new Promise(resolve => release = resolve);
  const updating = a('feishu/import', { selection }, 409);
  await started;
  await a('feishu/delete', { id: saved.id });
  release();
  await updating;
  assert.deepEqual((await a('feishu/status')).documents, []);
  delete control.wait;
  await a('feishu/import', { selection });
  control.rejectRevoke=true;
  await a('feishu/disconnect',{},502);assert.equal((await a('feishu/status')).state,'revoking');
  await a('feishu/spaces',{},409);
  control.rejectRevoke=false;
  await a('feishu/disconnect',{});assert.equal((await a('feishu/status')).state,'disconnected');
  assert.equal(oauth.at(-1).body.token,'fixture:owner');
  assert.equal((await a('feishu/document?id='+saved.id)).text,local.text);
  await a('feishu/delete',{id:saved.id});assert.deepEqual((await a('export')).records.feishu_documents,[]);
});

test('取消、过宽授权、撤销进行中的导入和配置缺失都不会写入知识文档',async t=>{
  const {register,control,oauth}=await fixture(t);
  const a=await register('cancel');
  const first=await begin(a);
  await a('feishu/cancel',{});
  assert.match(await callback(a,first,'cancel'),/feishu=invalid/);
  const rejected=await begin(a);
  assert.match(await callback(a,rejected,'over-scoped'),/feishu=failed/);assert.equal(oauth.at(-1).body.token,'fixture:over-scoped');
  const denied=await begin(a);
  assert.match(await a('feishu/callback?error=access_denied&state='+denied.searchParams.get('state'),undefined,303),/feishu=cancelled/);
  await bind(a,'okay');
  const spaces=await a('feishu/spaces',{}),nodes=await a('feishu/nodes',{selection:spaces.rows[0].folder});
  let release; const started=new Promise(resolve=>control.started=resolve);
  control.wait=new Promise(resolve=>release=resolve);
  const importRequest=a('feishu/import',{selection:nodes.rows[0].document},409);
  await started;await a('feishu/disconnect',{});release();await importRequest;
  assert.deepEqual((await a('feishu/status')).documents,[]);
  const unconfigured=await fixture(t,false), b=await unconfigured.register('unconfigured');
  assert.match((await b('feishu/status')).setup,/lark-cli/);await b('feishu/start',{},503);
});

test('本人逐份核对飞书写入，丢失建页和正文回执均不重复，私有空间或资料变动时终止', async t => {
  const {register,control,oauth} = await fixture(t);
  const owner = await register('writer'), other = await register('reader');
  await bind(owner,'first-read-only');
  await owner('feishu/write-library', {}, 403);
  async function authorize(client, code) {
    const url = new URL((await client('feishu/start', {includeWrite:true})).authorizationUrl);
    assert.equal(url.searchParams.get('scope'), [...feishuScopes, ...feishuWriteScopes].join(' '));
    return callback(client,url,code);
  }
  assert.match(await authorize(owner,'missing-scopes'),/feishu=failed/);
  assert.equal((await owner('feishu/status')).state,'connected');
  assert.equal((await owner('feishu/status')).writeAuthorized,false);
  assert.match(await authorize(owner,'publisher-owner'),/feishu=connected/);
  assert.equal(oauth.at(-1).body.token,'fixture:first-read-only');
  assert.match(await authorize(other,'publisher-other'),/feishu=connected/);

  const space = {space_id:'42',space_type:'my_library',visibility:'private',open_sharing:'closed',name:'我的文档库'};
  const node = {space_id:'42',node_token:'shadow',obj_type:'docx',obj_token:'document',node_type:'origin',
    title:'Shadow',parent_node_token:'',url:'https://tenant.feishu.cn/wiki/shadow'};
  const existing = [], keys = [], stored = new Map();
  let creates=0, writes=0, rejectCreate=true, loseCreate=true, loseWrite=true, dropBeforeWrite=true, revision=4, savedBlocks=[];
  control.remote = async (method,path,params,body) => {
    if (path.endsWith('/my_library')) return {space};
    if (path.endsWith('/get_node')) return {node:existing[0]};
    if (path.endsWith('/42/nodes') && method==='GET') return {items:existing,has_more:false};
    if (path.endsWith('/42/nodes') && method==='POST') {
      assert.deepEqual(body,{obj_type:'docx',node_type:'origin',title:'Shadow'});
      if (rejectCreate) {
        rejectCreate=false;
        throw Object.assign(Error('CLI rejected'),{stderr:JSON.stringify({ok:false,error:{type:'permission',code:131006}})});
      }
      creates++; existing.push(node);
      if (loseCreate) { loseCreate=false; throw Error('reply lost'); }
      return {node};
    }
    if (path.endsWith('/documents/document')) return {document:{document_id:'document',revision_id:revision}};
    if (path.endsWith('/blocks/document/children') && method==='GET') return {items:savedBlocks,has_more:false};
    if (path.endsWith('/blocks/document/children') && method==='POST') {
      assert.equal(params.document_revision_id,4);
      assert.equal(body.children[0].heading2.elements[0].text_run.content,'个人笔记');
      assert.equal(body.children.slice(1).map(b=>b.text.elements[0].text_run.content).join(''),'仅限本人选择的段落');
      keys.push(params.client_token);
      if (dropBeforeWrite) { dropBeforeWrite=false; throw Error('request dropped'); }
      if (!stored.has(params.client_token)) {
        writes++; revision++;
        savedBlocks=body.children.map((block,i) => ({...block,block_id:i?'paragraph':'header'}));
        stored.set(params.client_token,{children:savedBlocks});
      }
      if (loseWrite) { loseWrite=false; throw Error('response lost'); }
      return stored.get(params.client_token);
    }
    assert.fail(path);
  };
  await owner('personal/import',{documents:[{title:'个人笔记',text:'仅限本人选择的段落'}]});
  const noteId = (await owner('personal/knowledge')).records[0].id;
  const {target} = await owner('feishu/write-library',{});
  await other('feishu/publish-preview',{target,noteId},400);
  const theirLibrary = await other('feishu/write-library',{});
  await other('feishu/publish-preview',{target:theirLibrary.target,noteId},404);
  const preview = () => owner('feishu/publish-preview',{target,noteId});
  const confirm = (p, status = 200) => owner('feishu/publish',{confirmation:p.confirmation},status);
  const first = await preview();
  assert.equal(first.createsNotebook,true);
  assert.equal(first.text,'仅限本人选择的段落');
  assert.deepEqual([creates,writes],[0,0]);
  space.visibility='public';
  await confirm(first,409);
  space.visibility='private';
  space.open_sharing='open';
  await confirm(first,409);
  space.open_sharing='closed';
  await confirm(first,409);
  await confirm(first,409);
  assert.equal(creates,0);
  const retryCreate = await preview();
  assert.match(retryCreate.retryNotice,/再次创建/);
  await confirm(retryCreate,502);
  await confirm(retryCreate,409);
  assert.deepEqual([creates,writes],[1,0]);
  const second = await preview();
  assert.equal(second.link,'https://tenant.feishu.cn/wiki/shadow');
  assert.equal(second.createsNotebook,false);
  await confirm(second,502);
  await confirm(second,502);
  const saved = await confirm(second);
  assert.equal(saved.link,'https://tenant.feishu.cn/wiki/shadow#header');
  assert.deepEqual(await confirm(second),saved);
  assert.deepEqual([creates,writes,keys.length,new Set(keys).size],[1,1,2,1]);
  const [exported] = (await owner('export')).records.feishu_publications;
  assert.equal(exported.blockId, 'header');
  assert.equal(exported.client_token, undefined);
  assert.deepEqual((await other('export')).records.feishu_publications,[]);
  await owner('personal/delete',{id:noteId});
  await confirm(second,404);
  await owner('feishu/disconnect',{});
  await confirm(second,409);
});

test('飞书正文版本冲突须重核并确认，多个相同章节阻止重发', async t => {
  const {register,control} = await fixture(t);
  const client = await register('review');
  const auth = new URL((await client('feishu/start',{includeWrite:true})).authorizationUrl);
  await callback(client,auth,'publisher-review');
  const space = {space_id:'42',space_type:'my_library',visibility:'private',open_sharing:'closed',name:'我的'};
  const node = {space_id:'42',node_token:'shadow',node_type:'origin',obj_type:'docx',obj_token:'doc',title:'Shadow',parent_node_token:''};
  let revision = 1, children=[], calls=[];
  control.remote = async (method,path,params,body) => {
    if (path.endsWith('/my_library')) return {space};
    if (path.endsWith('/42/nodes')) return {items:[node],has_more:false};
    if (path.endsWith('/get_node')) return {node};
    if (path.endsWith('/documents/doc')) return {document:{document_id:'doc',revision_id:revision}};
    if (path.endsWith('/blocks/doc/children') && method === 'GET') {
      assert.equal(params.document_revision_id,revision);
      return {items:children,has_more:false};
    }
    if (path.endsWith('/blocks/doc/children') && method === 'POST') {
      calls.push({params,body});
      if (calls.length === 1) { revision++; throw Error('another editor saved first'); }
      assert.equal(params.document_revision_id,revision);
      revision++;
      children=body.children.map((block,n)=>({...block,block_id:'written'+n}));
      return {children};
    }
    assert.fail(path);
  };
  await client('personal/import',{documents:[{title:'复盘',text:'第一条'}]});
  const {id:noteId} = (await client('personal/knowledge')).records[0];
  const {target} = await client('feishu/write-library',{});
  const preview = () => client('feishu/publish-preview',{noteId,target});
  const save = (p,status=200) => client('feishu/publish',{confirmation:p.confirmation},status);
  const initial = await preview();
  await save(initial,502);
  await save(initial,409);
  const retry = await preview();
  assert.match(retry.retryNotice,/未找到/);
  assert.equal(calls.length,1);
  const duplicate = calls[0].body.children.map((block,n)=>({...block,block_id:'match'+n}));
  children = [...duplicate,...duplicate]; revision++;
  await save(retry,409);
  await client('feishu/publish-preview',{noteId,target},409);
  children = []; revision++;
  await save(retry,409);
  const final = await preview();
  assert.match((await save(final)).link,/#written0$/);
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].params.client_token,calls[1].params.client_token);
  assert.equal(calls[1].params.document_revision_id,4);
});
