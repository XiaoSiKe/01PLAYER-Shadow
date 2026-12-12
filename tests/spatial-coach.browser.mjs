import { openSettings } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSuite } from '../server/api.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { launchBrowser } from './browser.mjs';

test('手机预览后把一段反馈发给独立 A2A 服务，电脑审核并保存一项计划',{timeout:50_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-coach-ui-'));
  const database=join(dir,'peer.sqlite');
  const token=randomUUID();
  const peer=spawn(process.execPath,[fileURLToPath(new URL('../scripts/spatial-coach.mjs',import.meta.url))],
    {env:{COACH_DATABASE:database,SHADOW_COACH_TOKEN:token,COACH_PORT:'0'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if (peer.exitCode == null && peer.signalCode == null) {const end=once(peer,'exit');peer.kill();await end;}
    await rm(dir,{recursive:true,force:true});
  });
  const lines=createInterface({input:peer.stdout});
  const [first]=await once(lines,'line');lines.close();
  const endpoint=first.match(/http:\/\/127\.0\.0\.1:\d+\/a2a/)[0];
  const suite=createSuite({env:{PLAYER_DATA_DIR:join(dir,'host'),SHADOW_COACH_ENDPOINT:endpoint,SHADOW_COACH_TOKEN:token}});
  const assets=serveAssets(playerBuild);
  const server=createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));suite.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await launchBrowser();t.after(()=>browser.close());
  const phone=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const desktop=await browser.newContext({viewport:{width:1280,height:800}});
  const account={name:'教练验收',email:randomUUID()+'@example.test',password:randomUUID()};
  for(const [client,op] of [[phone,'register'],[desktop,'login']]) {
    const response=await client.request.post(origin+'/api/community/'+op,{data:account,
      headers:{origin,'X-Community-Request':'1','X-Player-Request':'1','Idempotency-Key':randomUUID()}});
    assert.ok(response.ok(),await response.text());
  }
  const other=await browser.newContext();
  const registered=await other.request.post(origin+'/api/community/register',{data:{...account,email:randomUUID()+'@example.test'},
    headers:{origin,'X-Community-Request':'1','X-Player-Request':'1','Idempotency-Key':randomUUID()}});
  assert.ok(registered.ok());
  const exported=async client=>{
    const res=await client.request.get(origin+'/api/player/v1/export',{headers:{'X-Player-Request':'1'}});
    assert.ok(res.ok(),await res.text());
    return (await res.json()).records.coach_delegations;
  };
  const player=await phone.newPage(),pc=await desktop.newPage();
  async function open(page) {
    await openSettings(page);
    await page.getByRole('button',{name:/^Agent 与记忆/}).click();
    await page.getByRole('button',{name:'空间设计教练',exact:true}).click();
    const panel=page.getByRole('dialog',{name:'委托空间设计教练'});
    await panel.getByLabel('将发送的原文').waitFor();
    return panel;
  }
  await player.goto(origin+'/player/');
  await player.getByLabel('给 Shadow 发消息').fill('未选中的交换生私人档案，停留区与主通行线交叉。');
  const mobilePanel=await open(player), chosen='停留区与主通行线交叉。';
  await mobilePanel.getByLabel('将发送的原文').fill(chosen);
  const peerDb=new DatabaseSync(database,{readOnly:true});t.after(()=>peerDb.close());
  assert.equal(peerDb.prepare('SELECT count(*) AS n FROM jobs').get().n,0);
  await mobilePanel.getByRole('button',{name:'确认委托并发送原文'}).click();
  await mobilePanel.getByText('教练处理中',{exact:true}).waitFor();
  assert.equal(peerDb.prepare('SELECT source FROM jobs').get().source,chosen);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
  assert.equal((await exported(phone))[0].source_text,chosen);
  assert.deepEqual(await exported(other),[]);
  await player.close();
  assert.equal(peerDb.prepare('SELECT state FROM jobs').get().state,'COMPLETED');
  await pc.goto(origin+'/player/');
  const panel=await open(pc);
  await panel.getByRole('button',{name:'核对进度'}).click();
  await panel.getByText(/完成标准.*一张标出通行线/).waitFor();
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
  await panel.getByLabel('计划标题').fill('周三核对两个交叉点');
  await panel.getByRole('button',{name:'确认保存到计划'}).click();
  await panel.getByRole('button',{name:'打开已保存计划'}).waitFor();
  assert.deepEqual(suite.db.prepare('SELECT title FROM tasks').all().map(x=>x.title),['周三核对两个交叉点']);
  await panel.getByRole('button',{name:'撤回原文，保留计划'}).click();
  await panel.getByText('已停止本地委托',{exact:true}).waitFor();
  assert.equal(suite.db.prepare('SELECT source_text FROM coach_delegations').get().source_text,'');
  const [record]=await exported(desktop);
  assert.equal(record.source_text,'');assert.equal(record.draft,null);assert.ok(record.task_id);
  await panel.getByRole('button',{name:'打开已保存计划'}).click();
  await pc.getByRole('dialog',{name:'修改待办',exact:true}).getByLabel('待办内容').waitFor();
});
