import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSuite } from '../server/api.mjs';
import { feishuScopes } from '../server/feishu-provider.mjs';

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
        scope: feishuScopes.join(' ') + (body.code === 'over-scoped' ? ' im:message' : '') });
    },
    async runCli(exe, args, options) {
      reads.push(args[2]);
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
