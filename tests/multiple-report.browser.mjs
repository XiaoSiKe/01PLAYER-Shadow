import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('首页进入原灵感页，打卡条刷新不重现，多份同时间日报跨刷新保留', {timeout:45000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-multiple-report-'));
  const suite=createSuite({env:{PLAYER_DATA_DIR:dir}});
  const assets=serveAssets(playerBuild);
  const server=createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(ready=>server.listen(0,'127.0.0.1',ready));
  t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));await suite.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await launchBrowser();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const errors=[],missing=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.status()===404)missing.push(response.url());});
  const headers={Origin:origin,'X-Community-Request':'1','X-Player-Request':'1','X-Player-Timezone':'Asia/Shanghai'};
  const registration=await page.request.post(origin+'/api/community/register',{headers,data:{
    name:'多日报玩家',email:randomUUID()+'@example.test',password:randomUUID()}});
  assert.ok(registration.ok(),await registration.text());
  await page.goto(origin+'/player/#today');
  await page.locator('.app[data-session-name="多日报玩家"]').waitFor();

  await page.locator('.home-interconnect').click();
  await page.waitForURL('**/#inspiration');
  await page.getByRole('region',{name:'对话灵感',exact:true}).waitFor();
  await page.goto(origin+'/player/#today');
  const checkin=page.getByRole('button',{name:'今日打卡',exact:true});
  await checkin.click();
  await page.getByText(/已坚持打卡 1 天/).waitFor();
  await page.reload();
  await page.locator('.app[data-session-name="多日报玩家"]').waitFor();
  assert.equal(await checkin.count(),0);

  await page.getByRole('button',{name:'日报',exact:true}).click();
  await page.getByRole('button',{name:'日报设置',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'日报设置',exact:true});
  await settings.getByRole('button',{name:'新建日报',exact:true}).click();
  await settings.getByLabel('日报名称',{exact:true}).fill('同刻日报');
  await settings.getByLabel('同刻日报推送时间',{exact:true}).fill('08:00');
  await settings.getByLabel('同刻日报提示词',{exact:true}).fill('整理今天最重要的三件事');
  await settings.getByRole('button',{name:'早报',exact:true}).click();
  assert.equal(await settings.getByLabel('早报推送时间',{exact:true}).inputValue(),'08:00');
  await settings.getByRole('button',{name:'同刻日报',exact:true}).click();
  await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/profile/save') && response.ok()),
    settings.getByRole('button',{name:'保存设置',exact:true}).click(),
  ]);
  await page.reload();
  await page.getByRole('button',{name:'日报',exact:true}).click();
  await page.getByRole('button',{name:'日报设置',exact:true}).click();
  const choices=settings.getByRole('group',{name:'选择日报',exact:true});
  assert.deepEqual(await choices.getByRole('button').allTextContents(),['早报','晚报','同刻日报']);
  await choices.getByRole('button',{name:'同刻日报',exact:true}).click();
  assert.equal(await settings.getByLabel('同刻日报推送时间',{exact:true}).inputValue(),'08:00');
  assert.equal(await settings.getByLabel('同刻日报提示词',{exact:true}).inputValue(),'整理今天最重要的三件事');
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:844});
    assert.ok(await settings.evaluate(element=>element.getBoundingClientRect().width<=innerWidth));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await choices.getByRole('button').evaluateAll(buttons=>buttons.every(button=>button.getBoundingClientRect().height>=44)));
  }
  const state=await (await page.request.get(origin+'/api/player/v1/state',{headers})).json();
  assert.equal(state.player.preferences.reportEditions.length,3);
  assert.equal(state.player.preferences.reportEditions.filter(item=>item.time==='08:00').length,2);
  await t.test('后台轮询对同时送达的未读日报分别通知，跳过已读日报', async()=>{
    await page.goto(origin+'/player/#today');
    await page.getByRole('button',{name:'新建日程',exact:true}).waitFor();
    const {id:owner,preferences}=state.player;
    const {day}=state.dailyReport;
    const insert=suite.db.prepare('INSERT INTO report_editions(owner_id,day,edition,body,delivered_at,read_at) VALUES(?,?,?,?,?,?)');
    const now=new Date().toISOString();
    for (const entry of preferences.reportEditions)
      insert.run(owner,day,entry.id,entry.name+'正文',now,entry.id==='evening'?now:null);
    await page.evaluate(()=>{
      window.notices=[];
      const worker={showNotification:async(title,{body,tag})=>window.notices.push({title,body,tag})};
      Object.defineProperty(navigator,'serviceWorker',{value:{register:async()=>worker,ready:Promise.resolve(worker)}});
      Object.defineProperty(window,'Notification',{value:{permission:'granted'}});
      Object.defineProperty(document,'hidden',{value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const key='shadow-report-delivered:'+owner;
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.ids.length>=2,key);
    const sent=await page.evaluate(key=>({notices:window.notices,receipt:JSON.parse(localStorage.getItem(key))}),key);
    const unread=preferences.reportEditions.filter(item=>item.id!=='evening');
    assert.deepEqual(sent.receipt,{day,ids:unread.map(item=>item.id)});
    assert.deepEqual(sent.notices,unread.map(item=>({
      title:'Shadow '+item.name,body:item.name+'正文',tag:'shadow-report-'+owner+'-'+day+'-'+item.id,
    })));
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(missing,[]);
});
